import { type GraphQLError, type GraphQLSchema } from 'graphql';
import { type ExecutionRequest, type ExecutionResult } from '@graphql-tools/utils';
import { handleMaybePromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import { BackboneStatus, setBackboneStatus } from './backboneStatus.js';
import { executeDataflowPlan } from './execute/dataflow.js';
import type { EntityReusePlanIndex } from './execute/entityReuse.js';
import { finalizeRootResult } from './execute/mergeResults.js';
import { executeSubscription } from './execute/resolveTo/subscription.js';
import { executeQueryPlanSelection } from './execute/runQueryPlan.js';
import { COERCED_VARIABLE_VALUES } from './execute/symbols.js';
import { buildDualVariableBags } from './execute/variables.js';
import { runQueryPlanPublish } from './pubsub/publish/run.js';
import { ensureVariableValue } from './runIf.js';
import type { BackboneExecutionContext, QueryPlan, QueryPlanNodes } from './types.js';

function stampVariableCoercionRequestErrors(errors: readonly GraphQLError[]): GraphQLError[] {
  for (const error of errors) {
    const existingHttp = error.extensions?.http;
    Object.defineProperty(error, 'extensions', {
      value: {
        ...error.extensions,
        http: {
          ...(existingHttp != null && typeof existingHttp === 'object' ? existingHttp : {}),
          status: 400,
        },
      },
    });
  }
  return [...errors];
}

const EMPTY_ENTITY_REUSE_INDEX: EntityReusePlanIndex = new Map();

export { WIRE_VARIABLE_VALUES } from './execute/symbols.js';
export { COERCED_VARIABLE_VALUES } from './execute/symbols.js';
export { LOCAL_ROOT_LEAF_KEYS } from './execute/symbols.js';
export { isLeafOutputType } from './execute/variables.js';
export { stampConcreteTypename } from './execute/mergeResults.js';
export { responsePathFromSegments } from './execute/errors.js';
export { errorPathSuffixUnder } from './execute/errors.js';
export { isGraphQLErrorLike } from './execute/errors.js';
export { errorFromFetchThrow } from './execute/errors.js';
export { maybeAbortMutationAfterNullifiedRoot } from './execute/errors.js';
export { finalizeRootResult } from './execute/mergeResults.js';
export { annotateValue } from './execute/mergeResults.js';
export { mergeRootValues } from './execute/mergeResults.js';
export { collectUsedVariableNames } from './plan/selection/usedVariables.js';
export { ensureUsedVariableValues } from './execute/variables.js';
export { collectEntitiesAtPathWithPaths } from './execute/entitiesAtPath.js';
export { collectEntitiesWithAncestorsAtPath } from './execute/entitiesAtPath.js';
export { executeDataflowPlan } from './execute/dataflow.js';
export { parentMatchesIslandType } from './execute/islandNode.js';
export { deepSetPath } from './execute/batchFetchNode.js';
export { buildDualVariableBags } from './execute/variables.js';

export function executeQueryPlan(
  schema: GraphQLSchema,
  plan: QueryPlan,
  request: ExecutionRequest,
): MaybePromise<ExecutionResult | AsyncIterable<ExecutionResult>> {
  // Live coerced map for Island / local getArgumentValues; wire bag for raw nodes.
  // Defaults / Yoga `undefined` ghosts are still handled on first read via
  // `ensureVariableValue` (Condition / runIf / node binds / Island args).
  const bags = buildDualVariableBags(schema, plan.operation, request);
  if (bags.ok === false) {
    // Request error: omit `data` so GraphQL over HTTP can return 4xx.
    // Match graphql-js and graphql-tools executor: `{ errors }` plus HTTP 400.
    const result: ExecutionResult = { errors: stampVariableCoercionRequestErrors(bags.errors) };
    // Handoff an empty coerced bag so executor projection does not rebuild
    // bags / re-parseValue valid scalars that already ran during this coerce.
    Object.defineProperty(result, COERCED_VARIABLE_VALUES, {
      value: {},
      enumerable: false,
      configurable: true,
      writable: true,
    });
    return result;
  }
  const variableValues: Record<string, any> = bags.coerced;
  const wireVariableValues: Record<string, any> = bags.wire;
  // Wire bag is built only from client-supplied names (GQL17 sources with own
  // `value`, including null; direct executor = request.variables). Keys are the
  // supplied set — no separate Symbol/WeakMap.
  const suppliedVariableNames = new Set<string>();
  for (const name of Object.keys(wireVariableValues)) {
    if (wireVariableValues[name] !== undefined) {
      suppliedVariableNames.add(name);
    }
  }

  const contextValue =
    request.context != null && typeof request.context === 'object'
      ? request.context
      : Object.create(null);
  // Direct executor (no root-proxy `info`): wire projection is the final result.
  const wireFinalResult = request.info == null;
  const ctx: BackboneExecutionContext = {
    schema,
    document: request.document,
    operation: plan.operation,
    fragments: plan.fragments,
    variableValues,
    wireVariableValues,
    variableSources: bags.sources,
    suppliedVariableNames,
    variableDefaults: plan.variableDefaults,
    contextValue,
    rootValue: request.rootValue,
    signal: request.signal,
    data: {},
    errors: [],
    // Always allocate: hash reuse keeps entity node request counts stable on
    // both wire and root-proxy paths (presence short-circuit alone is not
    // enough when a later node needs leaves from an earlier rep fetch).
    entityByRepHash: new Map(),
    entityReusePlanIndex: plan.entityReusePlanIndex ?? EMPTY_ENTITY_REUSE_INDEX,
    wireFinalResult,
    // Fuse client projection into finalize on the wire query/mutation path
    // (one tree walk). Subscriptions project per-event in the executor map.
    wireProjection:
      wireFinalResult && plan.projection != null && plan.operation.operation !== 'subscription'
        ? {
            projection: plan.projection,
            inPlace: plan.allowsInPlaceWireProjection === true,
          }
        : undefined,
    publishRootFields: plan.publishRootFields,
    finalizeRootFields: plan.finalizeRootFields,
  };

  const subscriptionRoot = plan.plan.subscription;
  if (subscriptionRoot != null && plan.operation.operation === 'subscription') {
    // Subscription node yields an AsyncIterable; status flips EXECUTING ->
    // HYDRATED per event inside executeSubscription (never left EXECUTING on
    // the caller's context when the stream ends before the first event).
    return executeSubscription(
      schema,
      subscriptionRoot,
      ctx,
      plan.plan.continuePlan,
      plan.plan.continueFlattenPaths,
    );
  }

  const selected = selectQueryPlanExecution(plan, ctx);
  ctx.concreteNodes = selected.concreteNodes;

  // Let root proxying / defaultMergedResolver know Island resolvers must use
  // originals while the plan runs (WeakMap — no Symbol on caller context).
  setBackboneStatus(contextValue, BackboneStatus.EXECUTING);
  const runPlan = () => {
    // Flat sync-topo execution skips the per-request dataflow pump when safe.
    // Both modes read the same nodes, dependencies, and topo order.
    if (selected.mode === 'syncTopo') {
      return executeQueryPlanSelection(selected, ctx);
    }
    return executeDataflowPlan(selected, ctx);
  };
  return handleMaybePromise(
    runPlan,
    () =>
      handleMaybePromise(
        () => runQueryPlanPublish(plan, ctx, request),
        () => finalizeRootResult(ctx),
      ),
    undefined,
    () => {
      // Transition even when the plan rejects so later field wrappers do not
      // take the in-progress Island path on a dead execution.
      setBackboneStatus(contextValue, BackboneStatus.HYDRATED);
    },
  );
}

function selectQueryPlanExecution(plan: QueryPlan, ctx: BackboneExecutionContext): QueryPlanNodes {
  const branches = plan.plan.branches;
  if (branches == null) {
    return plan.plan;
  }
  const value = ensureVariableValue(ctx.variableValues, branches.condition, ctx.variableDefaults);
  return value === true ? branches.ifPlan : branches.elsePlan;
}
