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
import { lazyVariableErrors } from './lazyVariables.js';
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
  // Live coerced map for local getArgumentValues; wire bag for raw hops.
  // `info.variableValues` means upstream already coerced. Otherwise each raw
  // variable is coerced on first read and cached. Defaults and Yoga `undefined`
  // ghosts are still handled on first read via `ensureVariableValue`.
  const bags = buildDualVariableBags(schema, plan.operation, request, plan.variableCoercers);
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
  const wireVariableValues = bags.wire;
  // Supplied names come from the flat wire map when it exists. Otherwise
  // GraphQL 17 sources are read directly: own `value`, skipping undefined.
  const suppliedVariableNames = new Set<string>();
  if (wireVariableValues != null) {
    for (const name of Object.keys(wireVariableValues)) {
      if (wireVariableValues[name] !== undefined) {
        suppliedVariableNames.add(name);
      }
    }
  } else if (bags.sources != null) {
    for (const name of Object.keys(bags.sources)) {
      const src = bags.sources[name];
      if (src == null || typeof src !== 'object') {
        continue;
      }
      if (!Object.prototype.hasOwnProperty.call(src, 'value')) {
        continue;
      }
      if ((src as { value: unknown }).value !== undefined) {
        suppliedVariableNames.add(name);
      }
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
    variableCoercers: plan.variableCoercers,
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
    // Fuse client projection into finalize (one tree walk, shared variable bag).
    // Subscriptions set projectionExecutionRoot per event before finalize.
    wireProjection:
      plan.projection != null
        ? {
            projection: plan.projection,
            inPlace: wireFinalResult && plan.allowsInPlaceWireProjection === true,
            preserveLocalRootLeaves: !wireFinalResult,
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
  const requestErrorFromLazy = () => {
    const errors = lazyVariableErrors(variableValues);
    if (errors == null) {
      return undefined;
    }
    const result: ExecutionResult = { errors: stampVariableCoercionRequestErrors(errors) };
    Object.defineProperty(result, COERCED_VARIABLE_VALUES, {
      value: {},
      enumerable: false,
      configurable: true,
      writable: true,
    });
    return result;
  };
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
    () => {
      const failed = requestErrorFromLazy();
      if (failed != null) {
        return failed;
      }
      return handleMaybePromise(
        () => runQueryPlanPublish(plan, ctx, request),
        () => {
          const result = finalizeRootResult(ctx);
          return requestErrorFromLazy() ?? result;
        },
      );
    },
    err => {
      const failed = requestErrorFromLazy();
      if (failed != null) {
        return failed;
      }
      throw err;
    },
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
  const value = ensureVariableValue(ctx.variableValues, branches.condition, ctx.variableCoercers);
  return value === true ? branches.ifPlan : branches.elsePlan;
}
