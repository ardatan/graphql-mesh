import type { DocumentNode, GraphQLField, GraphQLNamedOutputType, GraphQLSchema } from 'graphql';
import {
  getArgumentValues,
  getNamedType,
  getOperationAST,
  GraphQLError,
  isAbstractType,
  isListType,
  isObjectType,
  separateOperations,
  TypeInfo,
  visit,
  visitWithTypeInfo,
} from 'graphql';
import picomatch from 'picomatch';
import { Store, type GraphQLRateLimitDirectiveArgs, type Identity } from '@envelop/rate-limiter';
import {
  getFieldIdentity,
  getGraphQLRateLimiter,
} from '@envelop/rate-limiter/get-graphql-rate-limiter';
import { process } from '@graphql-mesh/cross-helpers';
import { stringInterpolator } from '@graphql-mesh/string-interpolation';
import type { KeyValueCache, MeshPlugin } from '@graphql-mesh/types';
import {
  asGetArgumentValuesVariables,
  getDefinedRootType,
  getDirectiveExtensions,
  memoize1,
  memoize3,
} from '@graphql-tools/utils';

const getOperationDocuments = memoize1(separateOperations);

export interface RateLimitConfig {
  type: string;
  field: string;
  max: number;
  ttl: number;
  /** Mesh template for the whole bucket key, including viewer identity when needed. */
  identifier?: string;
  /** Client-facing Mesh template. Select explicit safe fields, not secret headers. */
  message?: string;
}

export interface RateLimitPluginOptions {
  config?: RateLimitConfig[];
  cache: KeyValueCache;
}

type RateLimitDirectiveArgs = GraphQLRateLimitDirectiveArgs & { identifier?: string };

class RateLimitMeshStore extends Store {
  constructor(private cache: KeyValueCache) {
    super();
  }

  private async getCacheKey(identity: Identity): Promise<string> {
    const bytes = new TextEncoder().encode(
      JSON.stringify([identity.contextIdentity, identity.fieldIdentity]),
    );
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const hash = Array.from(new Uint8Array(digest), byte =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
    return `rate-limit:sha256:${hash}`;
  }

  async getForIdentity(identity: Identity): Promise<number[]> {
    return (await this.cache.get(await this.getCacheKey(identity))) || [];
  }

  async setForIdentity(identity: Identity, timestamps: number[], windowMs: number) {
    await this.cache.set(await this.getCacheKey(identity), timestamps, { ttl: windowMs / 1000 });
  }
}

function defaultIdentify(context: any = {}): string {
  return (
    context?.headers?.authorization ||
    context?.request?.headers?.get?.('authorization') ||
    context?.req?.socket?.remoteAddress ||
    context?.req?.connection?.remoteAddress ||
    context?.req?.ip ||
    context?.request?.headers?.get?.('x-forwarded-for') ||
    context?.headers?.['x-forwarded-for'] ||
    context?.headers?.host ||
    'unknown'
  );
}

function buildInterpolatorData(
  context: any,
  args: Record<string, unknown>,
  metadata: { root?: unknown; type?: GraphQLNamedOutputType; field?: GraphQLField<any, any> },
) {
  return {
    ...metadata,
    context,
    env: process.env,
    args,
  };
}

function getResponsePath(
  schema: GraphQLSchema,
  document: DocumentNode,
  path: readonly (string | number)[],
  operationName?: string,
) {
  const responsePath: string[] = [];
  let node: any = document;
  const operation = getOperationAST(document, operationName);
  let type: GraphQLNamedOutputType = getDefinedRootType(schema, operation.operation);
  for (const part of path) {
    node = node[part];
    if (node?.kind === 'Field') {
      const fieldName = node.name.value;
      let field: GraphQLField<any, any>;
      if (isObjectType(type)) {
        field = type.getFields()[fieldName];
      } else if (isAbstractType(type)) {
        for (const possibleType of schema.getPossibleTypes(type)) {
          field = possibleType.getFields()[fieldName];
          if (field) {
            break;
          }
        }
      }
      if (isListType(field?.type)) {
        responsePath.push('@');
      }
      responsePath.push(node.alias?.value ?? fieldName);
      if (field?.type) {
        type = getNamedType(field.type);
      }
    }
  }
  return responsePath;
}

export default function useMeshRateLimit({
  config = [],
  cache,
}: RateLimitPluginOptions): MeshPlugin<any> {
  // Keep the shared limiter's window, cost and store behavior, but adapt Mesh
  // templates here so its synthetic identifier argument never reaches messages.
  const rateLimiterFn = getGraphQLRateLimiter({
    identifyContext: identity => identity,
    store: new RateLimitMeshStore(cache),
  });
  const pendingBuckets = new Map<string, Promise<string | undefined>>();
  const checkRateLimit: typeof rateLimiterFn = (fieldName, params, options) => {
    const bucket = JSON.stringify([
      params.context,
      getFieldIdentity(fieldName, options.identityArgs ?? [], params.args),
    ]);
    const previous = pendingBuckets.get(bucket) ?? Promise.resolve(undefined);
    const current = previous
      .catch(() => undefined)
      .then(() => rateLimiterFn(fieldName, params, options));
    pendingBuckets.set(bucket, current);
    return current.finally(() => {
      if (pendingBuckets.get(bucket) === current) {
        pendingBuckets.delete(bucket);
      }
    });
  };
  const fieldConfigs = config.map(({ type, field, ttl, ...options }) => ({
    ...options,
    window: `${ttl}ms`,
    matchesType: picomatch(type),
    matchesField: picomatch(field),
  }));
  const getRateLimitConfig = memoize3(
    (
      schema: GraphQLSchema,
      type: GraphQLNamedOutputType,
      field: GraphQLField<any, any>,
    ): RateLimitDirectiveArgs | undefined => {
      const matches = fieldConfigs.filter(
        config => config.matchesType(type.name) && config.matchesField(field.name),
      );
      if (matches.length > 1) {
        throw new Error(
          `Config error: field '${type.name}.${field.name}' has multiple matching configuration`,
        );
      }
      const directive = getDirectiveExtensions(field, schema).rateLimit?.[0];
      if (directive && matches.length) {
        throw new Error(
          `Config error: field '${type.name}.${field.name}' has both a configuration and a directive`,
        );
      }
      return directive || matches[0];
    },
  );
  return {
    async onExecute({ args, setResultAndStopExecution }) {
      const { schema, document, contextValue: context, variableValues } = args;
      const operation = getOperationAST(document, args.operationName);
      const executionDocument = operation
        ? getOperationDocuments(document)[operation.name?.value ?? '']
        : document;
      const typeInfo = new TypeInfo(schema);
      const checks: (() => Promise<void>)[] = [];
      const errors: GraphQLError[] = [];
      visit(
        executionDocument,
        visitWithTypeInfo(typeInfo, {
          Field(node, _key, _parent, path) {
            const type = typeInfo.getParentType();
            const field = typeInfo.getFieldDef();
            if (!type || !field) {
              return;
            }
            const options = getRateLimitConfig(schema, type, field);
            if (!options) {
              return;
            }
            const fieldArgs = getArgumentValues(
              field,
              node,
              asGetArgumentValuesVariables(variableValues),
            );
            const data = buildInterpolatorData(context, fieldArgs, {
              root: args.rootValue,
              type,
              field,
            });
            const identifier =
              options.identifier != null
                ? String(stringInterpolator.parse(options.identifier, data) ?? '')
                : String(defaultIdentify(context));
            const message = String(
              stringInterpolator.parse(
                options.message ?? `Rate limit of "${type.name}.${field.name}" exceeded`,
                data,
              ),
            );
            const responsePath = getResponsePath(
              schema,
              executionDocument,
              path,
              args.operationName,
            );
            checks.push(async () => {
              const error = await checkRateLimit(
                `${type.name}.${field.name}`,
                { args: fieldArgs, context: identifier },
                {
                  ...options,
                  max: Number(options.max),
                  // An explicit identifier is the complete key. Only the legacy
                  // path appends identityArgs to the default viewer identity.
                  identityArgs: options.identifier != null ? [] : options.identityArgs,
                  message,
                },
              );
              if (error) {
                errors.push(
                  new GraphQLError(error, {
                    nodes: [node],
                    path: responsePath,
                    extensions: {
                      http: {
                        status: 429,
                        ...(options.window ? { headers: { 'Retry-After': options.window } } : {}),
                      },
                    },
                  }),
                );
              }
            });
          },
        }),
      );
      // Bucket queues also serialize read/write pairs across concurrent requests.
      for (const check of checks) {
        await check();
      }
      if (errors.length) {
        setResultAndStopExecution({ errors });
      }
    },
    onContextBuilding({ extendContext }) {
      extendContext({
        rateLimiterFn: (fieldName, params, options) =>
          checkRateLimit(
            fieldName,
            { ...params, context: String(defaultIdentify(params.context)) },
            options,
          ),
      });
    },
  };
}
