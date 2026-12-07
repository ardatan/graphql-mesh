import {
  getArgumentValues,
  getOperationAST,
  getVariableValues,
  GraphQLError,
  separateOperations,
  TypeInfo,
  versionInfo,
  visit,
  visitWithTypeInfo,
} from 'graphql';
import { stringInterpolator } from '@graphql-mesh/string-interpolation';
import type { MeshPlugin } from '@graphql-mesh/types';
import { coerceGetVariableValuesResult, memoize1 } from '@graphql-tools/utils';
import { createRateLimiter, getBucketKey } from './bucket.js';
import { createRateLimitConfigGetter } from './directive-adapter.js';
import { getExecutionDocument, RateLimitExpansionError } from './execution-document.js';
import { buildInterpolatorData, defaultIdentify } from './interpolation.js';
import type { RateLimitPluginOptions } from './options.js';
import { getResponsePath } from './response-path.js';

export type { RateLimitConfig, RateLimitPluginOptions } from './options.js';

const getOperationDocuments = memoize1(separateOperations);

export default function useMeshRateLimit({
  config = [],
  cache,
}: RateLimitPluginOptions): MeshPlugin<any> {
  // Keep the shared limiter's window, cost and store behavior, but adapt Mesh
  // templates here so its synthetic identifier argument never reaches messages.
  const checkRateLimit = createRateLimiter(cache);
  const getRateLimitConfig = createRateLimitConfigGetter(config);
  return {
    async onExecute({ args, setResultAndStopExecution }) {
      const { schema, document, contextValue: context, variableValues } = args;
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
        executionDocument = getExecutionDocument(
          getOperationDocuments(document)[operation.name?.value ?? ''],
          argumentVariables,
        );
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
