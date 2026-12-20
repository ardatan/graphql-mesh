import {
  defaultFieldResolver,
  defaultTypeResolver,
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
  type ExecutionArgs,
  type GraphQLSchema,
} from 'graphql';
import { stringInterpolator } from '@graphql-mesh/string-interpolation';
import type { MeshPlugin } from '@graphql-mesh/types';
import { coerceGetVariableValuesResult } from '@graphql-tools/utils';
import {
  createRateLimiter,
  getBucketKey,
  parseWindowMs,
  rateLimitCallCost,
  type RateLimitChargeReceipt,
} from './bucket.js';
import { createRateLimitConfigGetter } from './directive-adapter.js';
import { getExecutionDocument, RateLimitExpansionError } from './execution-document.js';
import {
  bindRateLimitContext,
  createExecutionStateHelpers,
  createRateLimitExecutionScope,
  rateLimitStateFromContext,
  responsePathFromInfo,
} from './execution-state.js';
import { resolveBucketIdentity } from './identity.js';
import { buildInterpolatorData, defaultIdentify } from './interpolation.js';
import { createNestedEnforcement, type RateLimitParentType } from './nested-enforcement.js';
import type { RateLimitDirectiveArgs, RateLimitPluginOptions } from './options.js';
import { getResponsePath } from './response-path.js';
import {
  decideNestedPreflight,
  rulesNeedConcreteArgumentDefaults,
  ruleUsesParent,
  selectRateLimitRule,
} from './rules.js';
import {
  createSelectionHelpers,
  declaredObjectTypesAlongPath,
  fragmentConditionsCanExclude,
} from './selection.js';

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
  const getRateLimitRules = createRateLimitConfigGetter(config);
  const scope = createRateLimitExecutionScope();
  const checkRateLimit = createRateLimiter(cache, rateLimitStateFromContext);
  const state = createExecutionStateHelpers(scope);
  const selection = createSelectionHelpers(scope, state);
  const nested = createNestedEnforcement(
    scope,
    state,
    selection,
    checkRateLimit,
    getRateLimitRules,
  );

  return {
    onPluginInit({ plugins }) {
      // Append after every plugin registered so far (and any later siblings once
      // the init loop reaches them). This onExecute runs last and re-wraps
      // whatever executor won setExecuteFn, including useJIT replacements.
      plugins.push({
        onExecute({ setExecuteFn, executeFn }) {
          setExecuteFn(async execArgs => {
            // Each execute call owns its state. Reusing one args object cannot
            // hand this invocation another call's admission.
            const invocation = state.createContextOnlyState();
            invocation.fieldResolver = execArgs.fieldResolver ?? defaultFieldResolver;
            const baseTypeResolver = execArgs.typeResolver ?? defaultTypeResolver;
            invocation.typeResolver = (value, context, info, abstractType) =>
              state.memoizeResolvedType(
                invocation,
                responsePathFromInfo(info.path),
                abstractType.name,
                value,
                () =>
                  baseTypeResolver(
                    state.unwrapListOccurrence(invocation, value),
                    context,
                    info,
                    abstractType,
                  ),
              );
            const boundArgs = {
              ...execArgs,
              contextValue: bindRateLimitContext(execArgs.contextValue, invocation),
              typeResolver: invocation.typeResolver,
            };
            const refresh = setInterval(() => {
              checkRateLimit.refreshPending(invocation.pendingReceipts).catch(() => undefined);
            }, 15_000);
            refresh.unref?.();
            try {
              const stopped = await preflightExecute(boundArgs);
              if (stopped) {
                return stopped;
              }
              return await executeFn(boundArgs);
            } finally {
              clearInterval(refresh);
              await checkRateLimit.releasePending(invocation.pendingReceipts);
            }
          });
        },
      });
    },
    onSchemaChange({ schema }) {
      nested.wrapNestedRateLimitedFields(schema);
    },
    async onExecute({ args }) {
      nested.wrapNestedRateLimitedFields(args.schema);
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

  async function preflightExecute(
    args: ExecutionArgs,
  ): Promise<{ errors: GraphQLError[] } | undefined> {
    const { schema, document, contextValue: context, variableValues } = args;
    nested.wrapNestedRateLimitedFields(schema);
    const operation = getOperationAST(document, args.operationName);
    if (!operation) {
      return undefined;
    }
    const coercedVariables = coerceGetVariableValuesResult(
      getVariableValues(schema, operation.variableDefinitions ?? [], variableValues ?? {}),
    );
    if ('errors' in coercedVariables) {
      // Let execution report its own coercion errors without charging a bucket.
      return undefined;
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
        return { errors: [error] };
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
          const responsePath = getResponsePath(schema, executionDocument, path, args.operationName);
          // Record before the rules check: the interface-returning parent
          // field often has no quota of its own.
          state.recordReturnedInterface(rateLimitStateFromContext(context), field, responsePath);
          const rateLimitParent =
            isObjectType(type) || isInterfaceType(type) ? (type as RateLimitParentType) : undefined;
          const effective = rateLimitParent
            ? nested.effectiveRateLimitRules(schema, rateLimitParent, field)
            : undefined;
          const rules =
            effective?.rules ??
            (rateLimitParent ? getRateLimitRules(schema, rateLimitParent, field) : undefined);
          if (!rules || !rateLimitParent) {
            return;
          }
          const bucketType = effective?.bucketType ?? rateLimitParent;
          const nestedField = ancestors.some(
            ancestor =>
              ancestor != null &&
              !Array.isArray(ancestor) &&
              (ancestor as { kind?: string }).kind === 'Field',
          );
          // Defer only when a local fragment condition can exclude this
          // parent. A guaranteed match such as `... on Node` under a Node
          // field still stops an exhausted static quota before parent work.
          // Keep the guard before argument coercion for fragments that may
          // be inactive.
          if (
            nestedField &&
            fragmentConditionsCanExclude(
              schema,
              declaredObjectTypesAlongPath(schema, executionDocument, path, args.operationName),
              ancestors,
            )
          ) {
            return;
          }
          // Interface argument defaults can differ from the executed
          // concrete defaults. Defer only when a static rule reads an
          // argument the request did not supply, or when a function can
          // read arguments that preflight cannot see yet.
          if (
            nestedField &&
            isInterfaceType(rateLimitParent) &&
            rulesNeedConcreteArgumentDefaults(
              rules,
              new Set((node.arguments ?? []).map(argument => argument.name.value)),
            )
          ) {
            return;
          }
          const interpolationType = isInterfaceType(bucketType) ? bucketType : rateLimitParent;
          const interpolationField = interpolationType.getFields()[field.name] ?? field;
          const fieldArgs = getArgumentValues(field, node, argumentVariables);
          const data = buildInterpolatorData(context, fieldArgs, {
            root: args.rootValue,
            type: interpolationType,
            field: interpolationField,
          });
          let options: RateLimitDirectiveArgs | undefined;
          if (nestedField) {
            // Nested parents do not exist yet. Charge context-only rules once
            // here (including static interface quotas) so an exhausted nested
            // cap can stop the operation before parent resolvers run.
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
          const cost = rateLimitCallCost(fieldArgs, options.arrayLengthField);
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
          const contextOnlyKey = state.contextOnlyShareKey(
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
            options.max,
          );
          const message = String(
            stringInterpolator.parse(
              options.message ?? `Rate limit of "${fieldName}" exceeded`,
              data,
            ),
          );
          // Preview when another ceiling can still refuse. A successful preview
          // stays read-only and the resolver debits after every ceiling admits.
          // A refused preview still records the rejected attempt.
          const previewCeiling =
            nestedField &&
            !ruleUsesParent(options) &&
            nested.needsCeilingPreview(schema, rateLimitParent, field.name);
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
                readOnly: previewCeiling,
                executionContext: context,
              },
            );
            if (error) {
              if (previewCeiling) {
                let receipt: RateLimitChargeReceipt | undefined;
                const consumed = await checkRateLimit(
                  fieldName,
                  { args: fieldArgs, context: identifier },
                  {
                    ...options,
                    max: Number(options.max),
                    identityArgs,
                    message,
                    readOnly: false,
                    executionContext: context,
                    onCharge: charged => {
                      receipt = charged;
                    },
                  },
                );
                // Capacity returned between the preview and this write. The
                // request still returns the preview refusal, so undo the debit.
                if (!consumed && receipt) {
                  try {
                    await checkRateLimit.refund(receipt);
                  } catch (error) {
                    receipt.refundFailed = true;
                    throw error;
                  }
                }
              }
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
            if (nestedField && !ruleUsesParent(options) && !previewCeiling) {
              state.markContextOnlyAdmitted(rateLimitStateFromContext(context), contextOnlyKey);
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
      return { errors };
    }
    return undefined;
  }
}
