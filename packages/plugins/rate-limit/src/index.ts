// Overlapping executes that reuse one context object need execution-scoped
// storage; AsyncLocalStorage is the Node primitive for that isolation.
// eslint-disable-next-line import/no-nodejs-modules
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  defaultFieldResolver,
  getArgumentValues,
  getOperationAST,
  getVariableValues,
  GraphQLError,
  isAbstractType,
  isInterfaceType,
  isObjectType,
  TypeInfo,
  versionInfo,
  visit,
  visitWithTypeInfo,
  type GraphQLField,
  type GraphQLInterfaceType,
  type GraphQLObjectType,
  type GraphQLResolveInfo,
  type GraphQLSchema,
} from 'graphql';
import { stringInterpolator } from '@graphql-mesh/string-interpolation';
import type { MeshPlugin } from '@graphql-mesh/types';
import { coerceGetVariableValuesResult } from '@graphql-tools/utils';
import { createRateLimiter, getBucketKey, parseWindowMs } from './bucket.js';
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

type RateLimitParentType = GraphQLObjectType | GraphQLInterfaceType;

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
  ruleUsesParent,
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
  // Share once-per-execution context-only admit/deny between nested preflight
  // and the resolver wrapper (abstract selections defer in preflight). Scoped
  // via AsyncLocalStorage so overlapping executes that reuse one context object
  // cannot share admissions.
  type ContextOnlyState = {
    admitted: Set<string>;
    denied: Map<string, GraphQLError>;
    inflight: Map<string, Promise<GraphQLError | undefined>>;
  };
  const contextOnlyAls = new AsyncLocalStorage<ContextOnlyState>();
  // Coordinate preflight (this plugin's onExecute) with a trailing onExecute that
  // wraps the final executor after later plugins (e.g. useJIT) call setExecuteFn.
  const contextOnlyStateByArgs = new WeakMap<object, ContextOnlyState>();

  function createContextOnlyState(): ContextOnlyState {
    return {
      admitted: new Set(),
      denied: new Map(),
      inflight: new Map(),
    };
  }

  function stateForExecuteArgs(args: object): ContextOnlyState {
    let state = contextOnlyStateByArgs.get(args);
    if (!state) {
      state = createContextOnlyState();
      contextOnlyStateByArgs.set(args, state);
    }
    return state;
  }

  function markContextOnlyAdmitted(key: string): void {
    contextOnlyAls.getStore()?.admitted.add(key);
  }

  /**
   * Drop list indices / list markers so matching list items share one
   * context-only result. Keep string response keys (including aliases) so
   * distinct locations stay distinct. Works for both runtime info paths
   * (`users.0.secret`) and document paths from {@link getResponsePath}
   * (`users.@.secret` or `users.secret`).
   */
  function normalizeResponseAncestry(path: ReadonlyArray<string | number>): string[] {
    return path.filter((part): part is string => typeof part === 'string' && part !== '@');
  }

  function contextOnlyShareKey(
    fieldName: string,
    bucketKey: string,
    cost: unknown,
    responsePath: ReadonlyArray<string | number>,
  ): string {
    return JSON.stringify([
      fieldName,
      bucketKey,
      String(cost ?? 1),
      normalizeResponseAncestry(responsePath),
    ]);
  }

  /**
   * Run a context-only bucket check once per key for this execution. Denied
   * results propagate to every sibling path; admitted keys skip re-check.
   */
  async function shareContextOnlyCheck(
    key: string,
    run: () => Promise<GraphQLError | undefined>,
  ): Promise<GraphQLError | undefined> {
    const state = contextOnlyAls.getStore();
    if (!state) {
      return run();
    }
    const denied = state.denied.get(key);
    if (denied) {
      return denied;
    }
    if (state.admitted.has(key)) {
      return undefined;
    }
    let pending = state.inflight.get(key);
    if (!pending) {
      pending = (async () => {
        try {
          const error = await run();
          if (error) {
            state.denied.set(key, error);
          } else {
            state.admitted.add(key);
          }
          return error;
        } finally {
          state.inflight.delete(key);
        }
      })();
      state.inflight.set(key, pending);
    }
    return pending;
  }

  /**
   * One ruleset per field: concrete (or current type) wins; inherit from an
   * interface only when the concrete field has no rate-limit rules. Preflight
   * and the nested wrapper must share this precedence so a field is never
   * charged against two policies.
   *
   * `bucketType` is the type coordinate used in bucket keys: the concrete type
   * when rules are direct, or the interface when rules are inherited. That keeps
   * an interface quota shared across implementing types (base behavior).
   */
  function effectiveRateLimitRules(
    schema: GraphQLSchema,
    type: RateLimitParentType,
    field: GraphQLField<unknown, unknown>,
  ):
    | {
        rules: RateLimitDirectiveArgs[];
        bucketType: RateLimitParentType;
      }
    | undefined {
    const direct = getRateLimitRules(schema, type, field);
    if (direct) {
      return { rules: direct, bucketType: type };
    }
    if (!isObjectType(type)) {
      return undefined;
    }
    for (const iface of type.getInterfaces()) {
      const ifaceField = iface.getFields()[field.name];
      if (!ifaceField) {
        continue;
      }
      const inherited = getRateLimitRules(schema, iface, ifaceField);
      if (inherited) {
        return { rules: inherited, bucketType: iface };
      }
    }
    return undefined;
  }

  /**
   * Nested enforcement is required when effective rules need `$this`, or when
   * the field can be selected under an interface (preflight defers abstracts).
   */
  function needsNestedEnforcement(
    schema: GraphQLSchema,
    type: GraphQLObjectType,
    field: GraphQLField<unknown, unknown>,
  ): boolean {
    const effective = effectiveRateLimitRules(schema, type, field);
    if (rulesUseParent(effective?.rules)) {
      return true;
    }
    for (const iface of type.getInterfaces()) {
      const ifaceField = iface.getFields()[field.name];
      if (!ifaceField) {
        continue;
      }
      const ifaceRules = getRateLimitRules(schema, iface, ifaceField);
      if (effective || ifaceRules) {
        return true;
      }
    }
    return false;
  }

  // Envelop calls onExecute with the schema that will run. onSchemaChange is not
  // guaranteed when the plugin is registered after the schema is already set.
  function wrapNestedRateLimitedFields(schema: GraphQLSchema) {
    if (wrappedSchemas.has(schema)) {
      return;
    }
    wrappedSchemas.add(schema);
    for (const type of Object.values(schema.getTypeMap())) {
      if (!isObjectType(type) || type.name.startsWith('__')) {
        continue;
      }
      for (const field of Object.values(type.getFields())) {
        if (!needsNestedEnforcement(schema, type, field)) {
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

  function runtimeParentType(
    schema: GraphQLSchema,
    info: GraphQLResolveInfo,
    parent: unknown,
  ): RateLimitParentType {
    if (isObjectType(info.parentType)) {
      return info.parentType;
    }
    // Interface / union selections keep the abstract parentType; prefer runtime.
    const typename =
      parent != null &&
      typeof parent === 'object' &&
      typeof (parent as { __typename?: unknown }).__typename === 'string'
        ? (parent as { __typename: string }).__typename
        : undefined;
    if (typename) {
      const runtime = schema.getType(typename);
      if (isObjectType(runtime)) {
        return runtime;
      }
    }
    return info.parentType as RateLimitParentType;
  }

  function rulesForResolvedField(
    schema: GraphQLSchema,
    info: GraphQLResolveInfo,
    parent: unknown,
  ):
    | {
        field: GraphQLField<unknown, unknown>;
        rules: RateLimitDirectiveArgs[];
        type: RateLimitParentType;
        bucketType: RateLimitParentType;
      }
    | undefined {
    const type = runtimeParentType(schema, info, parent);
    const field = type.getFields()[info.fieldName];
    if (!field) {
      return undefined;
    }
    const effective = effectiveRateLimitRules(schema, type, field);
    return effective
      ? { field, rules: effective.rules, type, bucketType: effective.bucketType }
      : undefined;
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
    const resolved = rulesForResolvedField(info.schema, info, parent);
    if (!resolved) {
      return undefined;
    }
    const withoutParent = buildInterpolatorData(context, fieldArgs, {
      type: resolved.type,
      field: resolved.field,
    });
    const preflight = decideNestedPreflight(resolved.rules, context, fieldArgs, withoutParent);
    if (preflight.kind === 'none') {
      return undefined;
    }
    const data = buildInterpolatorData(context, fieldArgs, {
      root: parent,
      type: resolved.type,
      field: resolved.field,
    });
    // Concrete-over-interface: always select against the runtime parent type.
    const options =
      preflight.kind === 'defer'
        ? selectRateLimitRule(resolved.rules, context, fieldArgs, data)
        : preflight.rule;
    if (!options) {
      return undefined;
    }
    const { identifier, identityArgs } = resolveBucketIdentity(options, context, fieldArgs, data);
    // Bucket coordinate: interface name when rules are inherited, else runtime type.
    const fieldName = `${resolved.bucketType.name}.${info.fieldName}`;
    const cost =
      (options.arrayLengthField &&
        (fieldArgs[options.arrayLengthField] as { length?: unknown } | null | undefined)?.length) ||
      1;
    const responsePath = responsePathFromInfo(info.path);
    const contextOnlyKey = contextOnlyShareKey(
      fieldName,
      getBucketKey(fieldName, identifier, fieldArgs, identityArgs, parseWindowMs(options.window)),
      cost,
      responsePath,
    );
    const message = String(
      stringInterpolator.parse(options.message ?? `Rate limit of "${fieldName}" exceeded`, data),
    );
    const runCheck = async (): Promise<GraphQLError | undefined> => {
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
    };
    // Context-only: one admit/deny per execution key (shared with preflight).
    if (!ruleUsesParent(options)) {
      const shared = await shareContextOnlyCheck(contextOnlyKey, runCheck);
      if (shared) {
        return new GraphQLError(shared.message, {
          nodes: info.fieldNodes,
          path: responsePath,
          extensions: shared.extensions,
        });
      }
      return undefined;
    }
    return runCheck();
  }

  return {
    onPluginInit({ plugins }) {
      // Append after every plugin registered so far (and any later siblings once
      // the init loop reaches them). This onExecute runs last and re-wraps
      // whatever executor won setExecuteFn, including useJIT replacements.
      plugins.push({
        onExecute({ args, setExecuteFn, executeFn }) {
          const state = stateForExecuteArgs(args);
          setExecuteFn(execArgs => contextOnlyAls.run(state, () => executeFn(execArgs)));
        },
      });
    },
    onSchemaChange({ schema }) {
      wrapNestedRateLimitedFields(schema);
    },
    async onExecute({ args, setResultAndStopExecution }) {
      const { schema, document, contextValue: context, variableValues } = args;
      const contextOnlyState = stateForExecuteArgs(args);
      wrapNestedRateLimitedFields(schema);
      return contextOnlyAls.run(contextOnlyState, async () => {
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
              const effective =
                isObjectType(type) || isInterfaceType(type)
                  ? effectiveRateLimitRules(schema, type, field)
                  : undefined;
              const rules = effective?.rules ?? getRateLimitRules(schema, type, field);
              if (!rules) {
                return;
              }
              const bucketType = effective?.bucketType ?? (type as RateLimitParentType);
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
                // Abstract parents resolve to concrete types at runtime. Defer so
                // the wrapper applies concrete-over-interface precedence once.
                if (isAbstractType(type)) {
                  return;
                }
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
              const fieldName = `${bucketType.name}.${field.name}`;
              // Capture argument effects without requiring JSON serializable scalar values.
              const cost =
                (options.arrayLengthField &&
                  (fieldArgs[options.arrayLengthField] as { length?: unknown } | null | undefined)
                    ?.length) ||
                1;
              const responseKey = JSON.stringify([
                responsePath,
                getBucketKey(
                  fieldName,
                  identifier,
                  fieldArgs,
                  identityArgs,
                  parseWindowMs(options.window),
                ),
                String(cost),
              ]);
              if (seenFields.has(responseKey)) {
                return;
              }
              seenFields.add(responseKey);
              const contextOnlyKey = contextOnlyShareKey(
                fieldName,
                getBucketKey(
                  fieldName,
                  identifier,
                  fieldArgs,
                  identityArgs,
                  parseWindowMs(options.window),
                ),
                cost,
                responsePath,
              );
              const message = String(
                stringInterpolator.parse(
                  options.message ?? `Rate limit of "${fieldName}" exceeded`,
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
                if (nested && !ruleUsesParent(options)) {
                  markContextOnlyAdmitted(contextOnlyKey);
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
      });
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
