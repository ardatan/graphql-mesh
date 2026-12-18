import {
  defaultFieldResolver,
  getArgumentValues,
  getOperationAST,
  getVariableValues,
  GraphQLError,
  isInterfaceType,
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
import { resolveBucketIdentity } from './identity.js';
import { buildInterpolatorData, defaultIdentify } from './interpolation.js';
import type { RateLimitDirectiveArgs, RateLimitPluginOptions } from './options.js';
import { getResponsePath } from './response-path.js';
import {
  decideNestedPreflight,
  rulesUseParent,
  ruleUsesParent,
  selectRateLimitRule,
} from './rules.js';

export type {
  IdentifyFn,
  RateLimitConfig,
  RateLimitMaxFn,
  RateLimitPluginOptions,
  RateLimitPredicate,
} from './options.js';
export {
  decideNestedPreflight,
  isRateLimitPredicateTrue,
  normalizeRateLimitPredicateTemplate,
  selectRateLimitRule,
} from './rules.js';

export default function useMeshRateLimit({
  config = [],
  cache,
}: RateLimitPluginOptions): MeshPlugin<any> {
  // Mesh-owned limiter (Redis atomic adapter or get/set). Adapt Mesh templates
  // here so a synthetic identifier argument never reaches messages.
  const checkRateLimit = createRateLimiter(cache);
  const getRateLimitRules = createRateLimitConfigGetter(config);
  const wrappedSchemas = new WeakSet<GraphQLSchema>();

  function parentDependentRules(
    schema: GraphQLSchema,
    type: GraphQLResolveInfo['parentType'],
    field: GraphQLField<unknown, unknown>,
  ): boolean {
    // Check concrete and interface policies. An interface `$this` rule must still
    // wrap the concrete resolver even when the concrete field has its own
    // parent-independent config (otherwise a deferred interface selection is lost).
    if (rulesUseParent(getRateLimitRules(schema, type, field))) {
      return true;
    }
    for (const iface of type.getInterfaces()) {
      const ifaceField = iface.getFields()[field.name];
      if (!ifaceField) {
        continue;
      }
      if (rulesUseParent(getRateLimitRules(schema, iface, ifaceField))) {
        return true;
      }
    }
    return false;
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
        if (!parentDependentRules(schema, type, field)) {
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

  function rulesForResolvedField(
    schema: GraphQLSchema,
    info: GraphQLResolveInfo,
  ): { field: GraphQLField<unknown, unknown>; rules: RateLimitDirectiveArgs[] } | undefined {
    const field = info.parentType.getFields()[info.fieldName];
    if (!field) {
      return undefined;
    }
    const direct = getRateLimitRules(schema, info.parentType, field);
    // Prefer parent-dependent rules for the wrapper path. Concrete parent-independent
    // config must not shadow an interface policy that was deferred from preflight.
    if (direct?.some(ruleUsesParent)) {
      return { field, rules: direct };
    }
    for (const iface of info.parentType.getInterfaces()) {
      const ifaceField = iface.getFields()[info.fieldName];
      if (!ifaceField) {
        continue;
      }
      const inherited = getRateLimitRules(schema, iface, ifaceField);
      if (inherited?.some(ruleUsesParent)) {
        return { field, rules: inherited };
      }
    }
    if (direct) {
      return { field, rules: direct };
    }
    for (const iface of info.parentType.getInterfaces()) {
      const ifaceField = iface.getFields()[info.fieldName];
      if (!ifaceField) {
        continue;
      }
      const inherited = getRateLimitRules(schema, iface, ifaceField);
      if (inherited) {
        return { field, rules: inherited };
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
    const resolved = rulesForResolvedField(info.schema, info);
    if (!resolved) {
      return undefined;
    }
    // Skip when preflight could already select a context-only rule (or skip).
    // Only charge here when selection / identity needed the GraphQL parent.
    const withoutParent = buildInterpolatorData(context, fieldArgs, {
      type: info.parentType,
      field: resolved.field,
    });
    const preflight = decideNestedPreflight(resolved.rules, context, fieldArgs, withoutParent);
    if (preflight.kind !== 'defer') {
      return undefined;
    }
    const data = buildInterpolatorData(context, fieldArgs, {
      root: parent,
      type: info.parentType,
      field: resolved.field,
    });
    const options = selectRateLimitRule(resolved.rules, context, fieldArgs, data);
    if (!options) {
      return undefined;
    }
    const { identifier, identityArgs } = resolveBucketIdentity(options, context, fieldArgs, data);
    const fieldName = `${info.parentType.name}.${info.fieldName}`;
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
            let rules = getRateLimitRules(schema, type, field);
            if (!rules && (isObjectType(type) || isInterfaceType(type))) {
              for (const iface of type.getInterfaces()) {
                const ifaceField = iface.getFields()[field.name];
                if (!ifaceField) {
                  continue;
                }
                rules = getRateLimitRules(schema, iface, ifaceField);
                if (rules) {
                  break;
                }
              }
            }
            if (!rules) {
              return;
            }
            const nested = ancestors.some(
              ancestor =>
                ancestor != null &&
                !Array.isArray(ancestor) &&
                (ancestor as { kind?: string }).kind === 'Field',
            );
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
            let options: RateLimitDirectiveArgs | undefined;
            if (nested) {
              // Nested parents do not exist yet. Charge context-only rules once
              // here; defer only when selection needs `$this`.
              const decision = decideNestedPreflight(rules, context, fieldArgs, data);
              if (decision.kind === 'defer' || decision.kind === 'none') {
                return;
              }
              options = decision.rule;
            } else {
              options = selectRateLimitRule(rules, context, fieldArgs, data);
              if (!options) {
                return;
              }
            }
            const { identifier, identityArgs } = resolveBucketIdentity(
              options,
              context,
              fieldArgs,
              data,
            );
            const fieldName = `${type.name}.${field.name}`;
            // Capture argument effects without requiring JSON serializable scalar values.
            const cost =
              (options.arrayLengthField &&
                (fieldArgs[options.arrayLengthField] as { length?: unknown } | null | undefined)
                  ?.length) ||
              1;
            const responseKey = JSON.stringify([
              responsePath,
              getBucketKey(fieldName, identifier, fieldArgs, identityArgs, options.window),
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
                  // An explicit identifier or identifyFn is the complete key. Only the
                  // default-viewer path appends identityArgs.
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
