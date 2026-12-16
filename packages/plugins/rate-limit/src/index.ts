import {
  defaultFieldResolver,
  getArgumentValues,
  getOperationAST,
  getVariableValues,
  GraphQLError,
  isObjectType,
  TypeInfo,
  versionInfo,
  visit,
  visitWithTypeInfo,
  type GraphQLField,
  type GraphQLResolveInfo,
  type GraphQLSchema,
} from 'graphql';
import { stringInterpolator } from '@graphql-mesh/string-interpolation';
import type { MeshPlugin } from '@graphql-mesh/types';
import { coerceGetVariableValuesResult } from '@graphql-tools/utils';
import { createRateLimiter, getBucketKey } from './bucket.js';
import { createRateLimitConfigGetter } from './directive-adapter.js';
import { getExecutionDocument, RateLimitExpansionError } from './execution-document.js';
import { buildInterpolatorData, defaultIdentify, templateUsesParent } from './interpolation.js';
import type { RateLimitDirectiveArgs, RateLimitPluginOptions } from './options.js';
import { getResponsePath } from './response-path.js';

export type { RateLimitConfig, RateLimitPluginOptions } from './options.js';

export default function useMeshRateLimit({
  config = [],
  cache,
}: RateLimitPluginOptions): MeshPlugin<any> {
  // Keep the shared limiter's window, cost and store behavior, but adapt Mesh
  // templates here so its synthetic identifier argument never reaches messages.
  const checkRateLimit = createRateLimiter(cache);
  const getRateLimitConfig = createRateLimitConfigGetter(config);
  const wrappedSchemas = new WeakSet<GraphQLSchema>();

  function parentDependentOptions(
    schema: GraphQLSchema,
    type: GraphQLResolveInfo['parentType'],
    field: GraphQLField<unknown, unknown>,
  ): boolean {
    let options = getRateLimitConfig(schema, type, field);
    if (!options) {
      for (const iface of type.getInterfaces()) {
        const ifaceField = iface.getFields()[field.name];
        if (!ifaceField) {
          continue;
        }
        options = getRateLimitConfig(schema, iface, ifaceField);
        if (options) {
          break;
        }
      }
    }
    return Boolean(
      options && (templateUsesParent(options.identifier) || templateUsesParent(options.message)),
    );
  }

  // Envelop calls onExecute with the schema that will run. onSchemaChange is not
  // guaranteed when the plugin is registered after the schema is already set.
  function wrapParentDependentFields(schema: GraphQLSchema) {
    if (wrappedSchemas.has(schema)) {
      return;
    }
    wrappedSchemas.add(schema);
    for (const type of Object.values(schema.getTypeMap())) {
      if (!isObjectType(type) || type.name.startsWith('__')) {
        continue;
      }
      for (const field of Object.values(type.getFields())) {
        if (!parentDependentOptions(schema, type, field)) {
          continue;
        }
        const resolve = field.resolve ?? defaultFieldResolver;
        field.resolve = async (parent, args, context, info) => {
          // Root fields are checked before execution, where the parent is the
          // operation root value. Nested fields only know their parent here.
          if (info.path.prev != null) {
            const error = await enforceResolvedField(parent, args, context, info);
            if (error) {
              throw error;
            }
          }
          return resolve(parent, args, context, info);
        };
      }
    }
  }

  function configForResolvedField(
    schema: GraphQLSchema,
    info: GraphQLResolveInfo,
  ): { field: GraphQLField<unknown, unknown>; options: RateLimitDirectiveArgs } | undefined {
    const field = info.parentType.getFields()[info.fieldName];
    if (!field) {
      return undefined;
    }
    const direct = getRateLimitConfig(schema, info.parentType, field);
    if (direct) {
      return { field, options: direct };
    }
    for (const iface of info.parentType.getInterfaces()) {
      const ifaceField = iface.getFields()[info.fieldName];
      if (!ifaceField) {
        continue;
      }
      const inherited = getRateLimitConfig(schema, iface, ifaceField);
      if (inherited) {
        return { field, options: inherited };
      }
    }
    return undefined;
  }

  function responsePathFromInfo(path: GraphQLResolveInfo['path']): Array<string | number> {
    const parts: Array<string | number> = [];
    let current: GraphQLResolveInfo['path'] | undefined = path;
    while (current) {
      parts.push(current.key);
      current = current.prev;
    }
    return parts.reverse();
  }

  async function enforceResolvedField(
    parent: unknown,
    fieldArgs: Record<string, unknown>,
    context: unknown,
    info: GraphQLResolveInfo,
  ): Promise<GraphQLError | undefined> {
    const resolved = configForResolvedField(info.schema, info);
    if (!resolved) {
      return undefined;
    }
    const { options } = resolved;
    if (!templateUsesParent(options.identifier) && !templateUsesParent(options.message)) {
      return undefined;
    }
    const data = buildInterpolatorData(context, fieldArgs, {
      root: parent,
      type: info.parentType,
      field: resolved.field,
    });
    const identifier =
      options.identifier != null
        ? String(stringInterpolator.parse(options.identifier, data) ?? '')
        : String(defaultIdentify(context));
    const fieldName = `${info.parentType.name}.${info.fieldName}`;
    const identityArgs = options.identifier != null ? [] : options.identityArgs;
    const responsePath = responsePathFromInfo(info.path);
    const message = String(
      stringInterpolator.parse(options.message ?? `Rate limit of "${fieldName}" exceeded`, data),
    );
    const error = await checkRateLimit(
      fieldName,
      { args: fieldArgs, context: identifier },
      {
        ...options,
        max: Number(options.max),
        identityArgs,
        message,
      },
    );
    if (!error) {
      return undefined;
    }
    return new GraphQLError(error, {
      nodes: info.fieldNodes,
      path: responsePath,
      extensions: {
        http: {
          status: 429,
          ...(options.window ? { headers: { 'Retry-After': options.window } } : {}),
        },
      },
    });
  }

  return {
    onSchemaChange({ schema }) {
      wrapParentDependentFields(schema);
    },
    async onExecute({ args, setResultAndStopExecution }) {
      const { schema, document, contextValue: context, variableValues } = args;
      wrapParentDependentFields(schema);
      const operation = getOperationAST(document, args.operationName);
      if (!operation) {
        return;
      }
      const coercedVariables = coerceGetVariableValuesResult(
        getVariableValues(schema, operation.variableDefinitions ?? [], variableValues ?? {}),
      );
      if ('errors' in coercedVariables) {
        // Let execution report its own coercion errors without charging a bucket.
        return;
      }
      // GraphQL 17 also needs source metadata; GraphQL 16 accepts the flat map.
      const argumentVariables = (
        versionInfo.major >= 17
          ? coercedVariables.variableValues
          : coercedVariables.variableValues.coerced
      ) as Parameters<typeof getArgumentValues>[2];
      let executionDocument: ReturnType<typeof getExecutionDocument>;
      try {
        executionDocument = getExecutionDocument(document, operation, argumentVariables);
      } catch (error) {
        if (error instanceof RateLimitExpansionError) {
          setResultAndStopExecution({ errors: [error] });
          return;
        }
        throw error;
      }
      const typeInfo = new TypeInfo(schema);
      const checks: (() => Promise<GraphQLError | undefined>)[] = [];
      const seenFields = new Set<string>();
      visit(
        executionDocument,
        visitWithTypeInfo(typeInfo, {
          Field(node, _key, _parent, path, ancestors) {
            const type = typeInfo.getParentType();
            const field = typeInfo.getFieldDef();
            if (!type || !field) {
              return;
            }
            const options = getRateLimitConfig(schema, type, field);
            if (!options) {
              return;
            }
            const nested = ancestors.some(
              ancestor =>
                ancestor != null &&
                !Array.isArray(ancestor) &&
                (ancestor as { kind?: string }).kind === 'Field',
            );
            // A nested parent object does not exist until its field resolves.
            // Parent-dependent templates are enforced in the wrapped resolver.
            if (
              nested &&
              (templateUsesParent(options.identifier) || templateUsesParent(options.message))
            ) {
              return;
            }
            const responsePath = getResponsePath(
              schema,
              executionDocument,
              path,
              args.operationName,
            );
            const fieldArgs = getArgumentValues(field, node, argumentVariables);
            const data = buildInterpolatorData(context, fieldArgs, {
              root: args.rootValue,
              type,
              field,
            });
            const identifier =
              options.identifier != null
                ? String(stringInterpolator.parse(options.identifier, data) ?? '')
                : String(defaultIdentify(context));
            const fieldName = `${type.name}.${field.name}`;
            const identityArgs = options.identifier != null ? [] : options.identityArgs;
            // Capture argument effects without requiring JSON serializable scalar values.
            const cost =
              (options.arrayLengthField &&
                (fieldArgs[options.arrayLengthField] as { length?: unknown } | null | undefined)
                  ?.length) ||
              1;
            const responseKey = JSON.stringify([
              responsePath,
              getBucketKey(fieldName, identifier, fieldArgs, identityArgs),
              String(cost),
            ]);
            if (seenFields.has(responseKey)) {
              return;
            }
            seenFields.add(responseKey);
            const message = String(
              stringInterpolator.parse(
                options.message ?? `Rate limit of "${type.name}.${field.name}" exceeded`,
                data,
              ),
            );
            checks.push(async () => {
              const error = await checkRateLimit(
                fieldName,
                { args: fieldArgs, context: identifier },
                {
                  ...options,
                  max: Number(options.max),
                  // An explicit identifier is the complete key. Only the legacy
                  // path appends identityArgs to the default viewer identity.
                  identityArgs,
                  message,
                },
              );
              if (error) {
                return new GraphQLError(error, {
                  nodes: [node],
                  path: responsePath,
                  extensions: {
                    http: {
                      status: 429,
                      ...(options.window ? { headers: { 'Retry-After': options.window } } : {}),
                    },
                  },
                });
              }
            });
          },
        }),
      );
      // Bucket queues serialize shared keys; independent checks run concurrently.
      // Promise.all retains visit order even if cache requests finish out of order.
      const errors = (await Promise.all(checks.map(check => check()))).filter(
        (error): error is GraphQLError => error !== undefined,
      );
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
