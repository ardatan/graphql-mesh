import { type GraphQLSchema } from 'graphql';
import { type ExecutionRequest, type ExecutionResult } from '@graphql-tools/utils';
import { handleMaybePromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import { BackboneStatus, setBackboneStatus } from './backboneStatus.js';
import { executeDataflowPlan } from './execute/dataflow.js';
import { buildEntityReusePlanIndex, type EntityReusePlanIndex } from './execute/entityReuse.js';
import { finalizeRootResult } from './execute/mergeResults.js';
import { executeSubscription, findRootSubscription } from './execute/resolveTo/subscription.js';
import { executeStitchPlanProgram } from './execute/runProgram.js';
import { COERCED_VARIABLE_VALUES } from './execute/symbols.js';
import { buildDualVariableBags } from './execute/variables.js';
import { planAllowsInPlaceWireProjection } from './project/inPlaceWire.js';
import { runStitchPlanPublish } from './pubsub/publish/run.js';
import { tryExecuteNarrowTape } from './tape/execute.js';
import { WRITTEN_RESULT_ENABLED } from './tape/flags.js';
import { maybeAttachWrittenStringify } from './tape/writtenFromObject.js';
import type { BackboneExecutionContext, StitchPlan, StitchPlanNode } from './types.js';

const entityReuseIndexByRoot = new WeakMap<StitchPlanNode, EntityReusePlanIndex>();

function entityReuseIndexFor(root: StitchPlanNode): EntityReusePlanIndex {
  let index = entityReuseIndexByRoot.get(root);
  if (index == null) {
    index = buildEntityReusePlanIndex(root);
    entityReuseIndexByRoot.set(root, index);
  }
  return index;
}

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
export { collectUsedVariableNames } from './execute/variables.js';
export { ensureUsedVariableValues } from './execute/variables.js';
export { collectEntitiesAtPathWithPaths } from './execute/entitiesAtPath.js';
export { collectEntitiesWithAncestorsAtPath } from './execute/entitiesAtPath.js';
export { executeDataflowPlan } from './execute/dataflow.js';
export { parentMatchesIslandType } from './execute/islandNode.js';
export { deepSetPath } from './execute/batchFetchNode.js';
export { buildDualVariableBags } from './execute/variables.js';

export function executeStitchPlan(
  schema: GraphQLSchema,
  plan: StitchPlan,
  request: ExecutionRequest,
): MaybePromise<ExecutionResult | AsyncIterable<ExecutionResult>> {
  // Live coerced map for Island / local getArgumentValues; wire bag for raw hops.
  // Defaults / Yoga `undefined` ghosts are still handled on first read via
  // `ensureVariableValue` (Condition / runIf / hop binds / Island args).
  const bags = buildDualVariableBags(schema, plan.operation, request);
  if (bags.ok === false) {
    const result: ExecutionResult = { data: null, errors: bags.errors };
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
    // Always allocate: hash reuse keeps entity hop request counts stable on
    // both wire and root-proxy paths (presence short-circuit alone is not
    // enough when a later hop needs leaves from an earlier rep fetch).
    entityByRepHash: new Map(),
    entityReusePlanIndex: entityReuseIndexFor(plan.root),
    wireFinalResult,
    // Fuse client projection into finalize on the wire query/mutation path
    // (one tree walk). Subscriptions project per-event in the executor map.
    wireProjection:
      wireFinalResult && plan.projection != null && plan.operation.operation !== 'subscription'
        ? {
            projection: plan.projection,
            inPlace: planAllowsInPlaceWireProjection(plan.root),
          }
        : undefined,
    planRoot: plan.root,
  };

  const subscriptionRoot = findRootSubscription(plan.root);
  if (subscriptionRoot != null && plan.operation.operation === 'subscription') {
    // Subscription hop yields an AsyncIterable; status flips EXECUTING ->
    // HYDRATED per event inside executeSubscription (never left EXECUTING on
    // the caller's context when the stream ends before the first event).
    return executeSubscription(
      schema,
      subscriptionRoot,
      ctx,
      plan.root === subscriptionRoot ? plan.schedule : undefined,
    );
  }

  // Let root proxying / defaultMergedResolver know Island resolvers must use
  // originals while the plan runs (WeakMap — no Symbol on caller context).
  setBackboneStatus(contextValue, BackboneStatus.EXECUTING);

  // Narrow eligibility-gated byte tape (federation-cell experiment). Undefined
  // means ineligible; null means started then failed -> object path below.
  if (wireFinalResult) {
    const tapeAttempt = tryExecuteNarrowTape(plan, ctx);
    if (tapeAttempt !== undefined) {
      return handleMaybePromise(
        () => tapeAttempt,
        tapeResult => {
          if (tapeResult != null) {
            setBackboneStatus(contextValue, BackboneStatus.HYDRATED);
            return tapeResult;
          }
          return runObjectPlan(plan, ctx, request, contextValue);
        },
        undefined,
        () => {
          setBackboneStatus(contextValue, BackboneStatus.HYDRATED);
        },
      );
    }
  }

  return runObjectPlan(plan, ctx, request, contextValue);
}

function runObjectPlan(
  plan: StitchPlan,
  ctx: BackboneExecutionContext,
  request: ExecutionRequest,
  contextValue: Record<string, any>,
): MaybePromise<ExecutionResult | AsyncIterable<ExecutionResult>> {
  const runPlan = () => {
    // Flat sync-topo program skips the per-request dataflow pump when safe.
    if (plan.program?.mode === 'syncTopo') {
      return executeStitchPlanProgram(plan.program, ctx);
    }
    return executeDataflowPlan(plan.root, ctx, plan.schedule);
  };
  return handleMaybePromise(
    runPlan,
    () =>
      handleMaybePromise(
        () => runStitchPlanPublish(plan, ctx, request),
        () => {
          const result = finalizeRootResult(ctx);
          // Idea C: attach written stringify over projected object JSON.
          if (WRITTEN_RESULT_ENABLED && result != null && typeof result === 'object') {
            return maybeAttachWrittenStringify(result as ExecutionResult);
          }
          return result;
        },
      ),
    undefined,
    () => {
      // Transition even when the plan rejects so later field wrappers do not
      // take the in-progress Island path on a dead execution.
      setBackboneStatus(contextValue, BackboneStatus.HYDRATED);
    },
  );
}
