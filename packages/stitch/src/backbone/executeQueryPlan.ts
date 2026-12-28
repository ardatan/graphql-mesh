import type { FieldNode, GraphQLError, GraphQLSchema } from 'graphql';
import { isAsyncIterable, type ExecutionRequest, type ExecutionResult } from '@graphql-tools/utils';
import { handleMaybePromise, isPromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import { BackboneStatus, setBackboneStatus } from './backboneStatus.js';
import { executeDataflowPlan } from './execute/dataflow.js';
import type { EntityReusePlanIndex } from './execute/entityReuse.js';
import {
  errorFromFetchThrow,
  isGraphQLErrorLike,
  locateRootFieldErrors,
} from './execute/errors.js';
import { getSubschemaExecutor } from './execute/executors.js';
import { planEnablesLeanWire } from './execute/leanWire.js';
import { finalizeRootResult } from './execute/mergeResults.js';
import { executeSubscription } from './execute/resolveTo/subscription.js';
import { executeQueryPlanSelection } from './execute/runQueryPlan.js';
import { buildDualVariableBags } from './execute/variables.js';
import { lazyVariableErrors } from './lazyVariables.js';
import { pickUsedRequestVariables, usedVariableNamesForDocument } from './plan/passthrough.js';
import { completedDataForQueryPlanPublish } from './projectResult.js';
import { flushQueryPlanPublish, runQueryPlanPublish } from './pubsub/publish/run.js';
import { ensureVariableValue, evaluateRunIf } from './runIf.js';
import type { BackboneExecutionContext, QueryPlan, QueryPlanNodes } from './types.js';

type PassthroughRoot = { responseKey: string; rootField: FieldNode };

function collectActivePassthroughRoots(
  plan: QueryPlan,
  gateVars: Record<string, any>,
): PassthroughRoot[] {
  const active: PassthroughRoot[] = [];
  for (const node of plan.plan.nodes) {
    if (node.kind !== 'Fetch' || node.rootField == null) {
      continue;
    }
    if (!evaluateRunIf(node.runIf, gateVars, plan.variableCoercers)) {
      continue;
    }
    const fields = node.rootFields?.length ? node.rootFields : [node.rootField];
    for (const rootField of fields) {
      active.push({
        responseKey: rootField.alias?.value ?? rootField.name.value,
        rootField,
      });
    }
  }
  return active;
}

/**
 * Passthrough returns the hop result as-is, so lean `pushResultErrors` never
 * runs. Locate pathless / remappable hop errors onto active roots and null
 * those fields (parity with classic Fetch + throw locate).
 */
function locatePassthroughHopResult(
  result: ExecutionResult,
  plan: QueryPlan,
  gateVars: Record<string, any>,
): ExecutionResult {
  if (!result.errors?.length) {
    return result;
  }
  const active = collectActivePassthroughRoots(plan, gateVars);
  if (active.length === 0) {
    return result;
  }
  const data: Record<string, any> =
    result.data != null && typeof result.data === 'object' && !Array.isArray(result.data)
      ? { ...(result.data as Record<string, any>) }
      : Object.create(null);
  const errors: GraphQLError[] = [];
  for (const err of result.errors) {
    const hasPath = isGraphQLErrorLike(err) && Array.isArray(err.path) && err.path.length > 0;
    if (hasPath) {
      const pathKey = String(err.path![0]);
      const matched = active.find(root => root.responseKey === pathKey) ?? active[0]!;
      errors.push(
        ...locateRootFieldErrors([err as GraphQLError], matched.responseKey, matched.rootField),
      );
      if (!(matched.responseKey in data)) {
        data[matched.responseKey] = null;
      }
    } else {
      for (const { responseKey, rootField } of active) {
        errors.push(...locateRootFieldErrors([err as GraphQLError], responseKey, rootField));
        if (!(responseKey in data)) {
          data[responseKey] = null;
        }
      }
    }
  }
  return { ...result, data, errors };
}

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

/**
 * If a lazy variable coerce failed while the plan ran, turn that into a
 * request error (`{ errors }` + HTTP 400) and drop `data`. Lazy coerce stores
 * errors on the bag instead of throwing mid-node.
 */
function lazyCoercionRequestError(
  variableValues: Record<string, any>,
): ExecutionResult | undefined {
  const errors = lazyVariableErrors(variableValues);
  if (errors == null) {
    return undefined;
  }
  return { errors: stampVariableCoercionRequestErrors(errors) };
}

export function executeQueryPlan(
  schema: GraphQLSchema,
  plan: QueryPlan,
  request: ExecutionRequest,
): MaybePromise<ExecutionResult | AsyncIterable<ExecutionResult>> {
  // Direct executor only: one transform-free subschema owns the whole op.
  // Forward the client document + used wire variables (no hop bind /
  // projection / publish). Root-proxy (`request.info`) keeps stitch execute.
  if (plan.passthrough != null && request.info == null) {
    const subschema = plan.passthrough.subschema;
    const contextValue =
      request.context != null && typeof request.context === 'object'
        ? request.context
        : Object.create(null);
    // Same lifecycle as the normal path so Island wrappers see HYDRATED after.
    setBackboneStatus(contextValue, BackboneStatus.EXECUTING);
    const used = usedVariableNamesForDocument(request.document, plan.operation);
    // Coerced bag for throw-path runIf (@skip/@include). Hop still gets wire.
    let coercedVariableValues: Record<string, any> | undefined;
    // Request-error parity: coerce used vars with stitch messages / HTTP 400.
    // Unused invalid keys stay omitted (lazy product). On success, hop still
    // gets the original wire values, not the coerced bag.
    if (plan.hasClientVariables !== false) {
      const bags = buildDualVariableBags(schema, plan.operation, request, plan.variableCoercers);
      if (bags.ok === false) {
        setBackboneStatus(contextValue, BackboneStatus.HYDRATED);
        return { errors: stampVariableCoercionRequestErrors(bags.errors) };
      }
      for (const name of used) {
        ensureVariableValue(bags.coerced, name, plan.variableCoercers);
      }
      const failed = lazyCoercionRequestError(bags.coerced);
      if (failed != null) {
        setBackboneStatus(contextValue, BackboneStatus.HYDRATED);
        return failed;
      }
      coercedVariableValues = bags.coerced;
    }
    const variables = pickUsedRequestVariables(request.variables, used);
    const executor = getSubschemaExecutor(subschema, contextValue);
    return handleMaybePromise(
      () =>
        executor({
          document: request.document,
          variables,
          context: request.context,
          rootValue: subschema.rootValue ?? request.rootValue,
          operationName: request.operationName ?? plan.operation.name?.value,
          operationType: plan.operation.operation,
          signal: request.signal,
          extensions: request.extensions,
          subgraphName: subschema.name,
        }) as MaybePromise<ExecutionResult | AsyncIterable<ExecutionResult>>,
      result => {
        if (isAsyncIterable(result)) {
          return result;
        }
        return locatePassthroughHopResult(
          result,
          plan,
          coercedVariableValues ?? Object.create(null),
        );
      },
      err => {
        // Match classic root Fetch `writeRootThrowFailure`: locate at each
        // active root response key (lean remapping never runs on passthrough).
        // Passthrough eligibility already excludes non-null roots, so field
        // nulls are safe without gateway null bubbling.
        const gateVars = coercedVariableValues ?? Object.create(null);
        const active = collectActivePassthroughRoots(plan, gateVars);
        const data: Record<string, null> = Object.create(null);
        for (const { responseKey } of active) {
          data[responseKey] = null;
        }
        const alreadyLocated =
          isGraphQLErrorLike(err) && Array.isArray(err.path) && err.path.length > 0;
        const errors: GraphQLError[] = [];
        if (active.length === 0) {
          errors.push(errorFromFetchThrow(err, subschema, 'unknown'));
          return { data: null, errors };
        }
        if (alreadyLocated) {
          // Keep a pre-pathed throw once; still null every active root.
          // Match fallback AST node to path[0] so locations do not point at a
          // different root when the throw had no nodes of its own.
          const pathKey = String(err.path![0]);
          const matched = active.find(root => root.responseKey === pathKey);
          errors.push(
            errorFromFetchThrow(
              err,
              subschema,
              matched?.responseKey ?? pathKey,
              matched?.rootField,
            ),
          );
        } else {
          for (const { responseKey, rootField } of active) {
            errors.push(errorFromFetchThrow(err, subschema, responseKey, rootField));
          }
        }
        return { data, errors };
      },
      () => {
        setBackboneStatus(contextValue, BackboneStatus.HYDRATED);
      },
    );
  }

  // Live coerced map for local getArgumentValues; wire bag for raw hops.
  // No client variable definitions: empty bags (hop-generated vars still bind).
  // `info.variableValues` means upstream already coerced. Otherwise each raw
  // variable is coerced on first read and cached. Defaults and Yoga `undefined`
  // ghosts are still handled on first read via `ensureVariableValue`.
  const bags =
    plan.hasClientVariables === false
      ? { ok: true as const, wire: undefined, coerced: Object.create(null) as Record<string, any> }
      : buildDualVariableBags(schema, plan.operation, request, plan.variableCoercers);
  if (bags.ok === false) {
    // Request error: omit `data` so GraphQL over HTTP can return 4xx.
    return { errors: stampVariableCoercionRequestErrors(bags.errors) };
  }
  const variableValues: Record<string, any> = bags.coerced;
  const wireVariableValues = bags.wire;

  const contextValue =
    request.context != null && typeof request.context === 'object'
      ? request.context
      : Object.create(null);
  // Direct executor (no root-proxy `info`): wire projection is the final result.
  const wireFinalResult = request.info == null;
  const leanWire = wireFinalResult && planEnablesLeanWire(plan);
  const ctx: BackboneExecutionContext = {
    schema,
    document: request.document,
    operation: plan.operation,
    fragments: plan.fragments,
    variableValues,
    wireVariableValues,
    variableSources: bags.sources,
    variableCoercers: plan.variableCoercers,
    contextValue,
    rootValue: request.rootValue,
    signal: request.signal,
    data: {},
    errors: [],
    // Lazy: rememberEntityForReuse allocates on first write. All-thin
    // Lean schedule clears this and uses plan-stamped reuseFrom only.
    entityByRepHash: undefined,
    entityReusePlanIndex: plan.entityReusePlanIndex ?? EMPTY_ENTITY_REUSE_INDEX,
    wireFinalResult,
    leanWire,
    // Natural leanWire ⇒ no cross-node hash. All-thin + prefetch clears this.
    leanSkipHashRemember: leanWire === true,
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
    clientResponseKeys: plan.clientResponseKeys,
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

  // Mutations: coerce every client variable before any root resolver runs so
  // an invalid later arg cannot leave an earlier write committed.
  if (plan.operation.operation === 'mutation' && plan.hasClientVariables !== false) {
    const defs = plan.operation.variableDefinitions;
    if (defs != null && defs.length > 0) {
      for (const definition of defs) {
        ensureVariableValue(variableValues, definition.variable.name.value, plan.variableCoercers);
      }
      const failed = lazyCoercionRequestError(variableValues);
      if (failed != null) {
        setBackboneStatus(contextValue, BackboneStatus.HYDRATED);
        return failed;
      }
    }
  }

  const selected = selectQueryPlanExecution(plan, ctx);
  ctx.concreteNodes = selected.concreteNodes;

  // Let root proxying / defaultMergedResolver know Island resolvers must use
  // originals while the plan runs (WeakMap — no Symbol on caller context).
  // Also required for direct-wire plans that still include Island hops.
  setBackboneStatus(contextValue, BackboneStatus.EXECUTING);

  const runPlan = () => {
    // Flat sync-topo execution skips the per-request dataflow pump when safe.
    // Both modes read the same nodes, dependencies, and topo order.
    if (selected.mode === 'syncTopo') {
      return executeQueryPlanSelection(selected, ctx);
    }
    return executeDataflowPlan(selected, ctx);
  };

  // Lean wire query: sync schedule + no publish → lean finalize
  // (no handleMaybePromise nesting, no publish/flush handoff).
  const leanSyncWire =
    wireFinalResult &&
    selected.mode === 'syncTopo' &&
    plan.publish == null &&
    plan.operation.operation === 'query';

  if (leanSyncWire) {
    const finish = (): ExecutionResult => {
      try {
        const failed = lazyCoercionRequestError(variableValues);
        if (failed != null) {
          return failed;
        }
        const result = finalizeRootResult(ctx);
        const afterProject = lazyCoercionRequestError(variableValues);
        return afterProject ?? result;
      } finally {
        setBackboneStatus(contextValue, BackboneStatus.HYDRATED);
      }
    };
    const scheduled = runPlan();
    if (!isPromise(scheduled)) {
      return finish();
    }
    return handleMaybePromise(
      () => scheduled,
      finish,
      err => {
        setBackboneStatus(contextValue, BackboneStatus.HYDRATED);
        const failed = lazyCoercionRequestError(variableValues);
        if (failed != null) {
          return failed;
        }
        throw err;
      },
    );
  }

  return handleMaybePromise(
    runPlan,
    () => {
      const failed = lazyCoercionRequestError(variableValues);
      if (failed != null) {
        return failed;
      }
      return handleMaybePromise(
        () => runQueryPlanPublish(plan, ctx, request),
        () => {
          const result = finalizeRootResult(ctx);
          const afterProject = lazyCoercionRequestError(variableValues);
          if (afterProject != null) {
            return afterProject;
          }
          // Publish after projection so rejected non-null scalars never reach
          // the broker. Uses ctx.variableValues directly (no result Symbol).
          const publishData = completedDataForQueryPlanPublish(
            schema,
            plan.operation,
            plan.fragments,
            variableValues,
            result,
            plan.projection,
          );
          const publishResult =
            publishData === result.data ? result : { ...result, data: publishData };
          return handleMaybePromise(
            () => flushQueryPlanPublish(request.context, publishResult),
            () => result,
            () => result,
          );
        },
      );
    },
    err => {
      const failed = lazyCoercionRequestError(variableValues);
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
