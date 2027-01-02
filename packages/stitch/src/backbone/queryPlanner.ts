import {
  type FragmentDefinitionNode,
  type GraphQLSchema,
  type OperationDefinitionNode,
} from 'graphql';
import { findClientKeyClashes, isolateClientKeys } from '@graphql-tools/delegate';
import { getStitchingInfo } from '../getStitchingInfo.js';
import { emptyQueryPlanExecution } from './compileQueryPlan.js';
import { buildCompleteQueryPlan } from './plan/complete/buildCompleteQueryPlan.js';
import { variablesForcingSkipIncludePresent } from './plan/complete/runIfRoot.js';
import { OVERRIDE_LABELS_CONTEXT_KEY } from './plan/constants.js';
import { schemaNestsQueryType } from './plan/nestedRoot/schema.js';
import { splitNestedRoots } from './plan/nestedRoot/split.js';
import { detectPassthroughSubschema } from './plan/passthrough.js';
import { buildProjectionPlan } from './plan/projection/build.js';
import type { PlanCtx } from './plan/resolveTo/deps.js';
import { compileVariableCoercers } from './plan/variableCoercers.js';
import { wireNestedPlanners } from './plan/wireNestedPlanners.js';
import { prepareMutationPubSubPublishPlan } from './pubsub/publish/plan.js';
import { shareFragmentsLike } from './referencedFragments.js';
import type { QueryPlan } from './types.js';

export { mergeLocalFieldNodesForTest } from './plan/local/islands.js';
export { localFieldNodeContractKey } from './plan/local/nodeMetaMore.js';
export {
  collapseSameSubschemaEntityFetchesForTest,
  expandBatchFetchForTest,
  optimizeQueryPlanForTest,
} from './plan/optimize/optimizeCore.js';
export { coalesceFetchKey, entityBatchKey } from './plan/optimize/fetchKeys.js';
export { fieldNodeKey } from './plan/selection/fieldNodeKey.js';
export { stampSkipIncludeOntoFields } from './plan/selection/skipIncludeStamp.js';

/**
 * Build a stitch plan for one operation. Caller extracts `operation` /
 * `fragments` from the document. Variable-independent: root `@skip`/`@include`
 * become node `runIf` gates (with plan-time vars forced so every selection stays
 * present). Progressive override uses `activeLabels` only.
 */
export function buildQueryPlan(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  fragments: Record<string, FragmentDefinitionNode>,
  activeLabels?: Iterable<string> | null,
): QueryPlan {
  const plan = buildOperationPlan(schema, operation, fragments, activeLabels);
  return schemaNestsQueryType(schema)
    ? splitNestedRoots(schema, operation, fragments, plan, (mainOperation, mainFragments) =>
        buildOperationPlan(schema, mainOperation, mainFragments, activeLabels),
      )
    : plan;
}

function buildOperationPlan(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  fragments: Record<string, FragmentDefinitionNode>,
  activeLabels?: Iterable<string> | null,
): QueryPlan {
  const stitchingInfo = getStitchingInfo(schema);

  const hasClientVariables = (operation.variableDefinitions?.length ?? 0) > 0;
  if (!stitchingInfo) {
    return {
      operation,
      fragments,
      plan: emptyQueryPlanExecution(),
      hasClientVariables,
      variableCoercers: hasClientVariables ? compileVariableCoercers(schema, operation) : undefined,
      projection: buildProjectionPlan(schema, operation, fragments),
      incomplete: true,
      incompleteReasons: new Set(['Schema is not a stitched schema']),
    };
  }

  // Named call so bundlers with sideEffects:false keep the registration.
  wireNestedPlanners();

  // Mutation `@pubsubPublish`: collect plan descriptors + inject entity keys
  // into the planning operation (node documents). Client request doc stays as is.
  const preparedPublish = prepareMutationPubSubPublishPlan(schema, operation, fragments);
  let planningOperation = preparedPublish.planningOperation;
  let planningFragments = preparedPublish.planningFragments;

  // Subscription `@resolveTo(pubsubTopic:)` is planned as Subscription;
  // other subscription roots still fall back to schema execute in the executor.

  // Abstract / interface / union selections are planned (inline fragments on
  // root + entity nodes on concrete members). Do not mark incomplete solely for
  // abstracts - Cast/Flatten gaps must fail at execute so we fix plan quality.

  // Diagnostic bag stays outside try so catch can still return it.
  const incompleteReasons = new Set<string>();
  let planCtx: PlanCtx | undefined;
  // A client alias can take the name of a key Stitching needs on the same object.
  // Such fields get an internal response name in everything the plan executes.
  let executeOperation = operation;
  let executeFragments = fragments;
  let clashes: ReturnType<typeof findClientKeyClashes>;
  try {
    clashes = findClientKeyClashes(schema, stitchingInfo, operation, fragments);
    if (clashes != null) {
      ({ operation: executeOperation, fragments: executeFragments } = isolateClientKeys(
        clashes,
        operation,
        fragments,
      ));
      ({ operation: planningOperation, fragments: planningFragments } =
        preparedPublish.planningOperation === operation &&
        preparedPublish.planningFragments === fragments
          ? { operation: executeOperation, fragments: executeFragments }
          : isolateClientKeys(clashes, planningOperation, planningFragments));
    }
    shareFragmentsLike(planningFragments, executeFragments);
    // Single PlanCtx fill for this plan build. Labels-only bag (not full request
    // context) for override handlers; empty Set = all labels off. planVars forces
    // @skip/@include present so every selection stays in the plan.
    planCtx = {
      schema,
      stitchingInfo,
      incompleteReasons,
      context: {
        [OVERRIDE_LABELS_CONTEXT_KEY]: activeLabels != null ? activeLabels : new Set<string>(),
      },
      planVars: variablesForcingSkipIncludePresent(planningOperation, planningFragments, {}),
      operation: planningOperation,
      fragments: planningFragments,
      executeOperation,
      executeFragments,
      fieldNodesByFieldOverlay: Object.create(null),
      resolveToRssRemaps: new Map(),
      ...(preparedPublish.publish?.didInjectKeys
        ? {
            pubsubPublishInject: {
              keyAliasPrefix: preparedPublish.publish.keyAliasPrefix,
              typenameAlias: preparedPublish.publish.typenameAlias,
            },
          }
        : {}),
    };
    // Execute stamps already read the client operation. The flat execution is
    // compiled once from that stamped root, including pubsub-injected plans.
    const plan = buildCompleteQueryPlan(planCtx);
    // Node Fetches already carry injected selections. Keep the client operation
    // and fragments on the plan so projection never re-synthesizes inject aliases.
    plan.operation = executeOperation;
    plan.clientResponseKeys = clashes?.clientResponseKeys;
    // Planning may add filtered fragment definitions. Execute and projection
    // must still find a spread that points at one of those definitions.
    plan.fragments =
      planCtx.fragments === executeFragments
        ? executeFragments
        : { ...executeFragments, ...planCtx.fragments };
    // Client operation is the source of truth for the dual-bag fast path.
    plan.hasClientVariables = hasClientVariables;
    if (!hasClientVariables) {
      plan.variableCoercers = undefined;
    }
    // Client operation projection (not the pubsub-injected planning document).
    plan.projection = buildProjectionPlan(
      schema,
      executeOperation,
      executeFragments,
      clashes?.clientResponseKeys,
    );
    // Stamp after projection: eligibility needs identity-projection + complete plan.
    if (!plan.incomplete) {
      const passthroughSubschema = detectPassthroughSubschema(
        schema,
        plan.plan,
        operation,
        plan.projection,
      );
      if (passthroughSubschema != null) {
        plan.passthrough = { subschema: passthroughSubschema };
      }
    }
    if (preparedPublish.publish) {
      plan.publish = preparedPublish.publish;
      // Pubsub publish needs stitch execute; never passthrough the raw hop.
      plan.passthrough = undefined;
    }
    return plan;
  } catch (err) {
    const reason =
      err instanceof Error
        ? `Plan build failed: ${err.message}`
        : `Plan build failed: ${String(err)}`;
    // Projection build can fail for the same reason as the plan (e.g. subscription
    // on a query-only schema). Keep the incomplete plan return; do not rethrow.
    let projection: ReturnType<typeof buildProjectionPlan> | undefined;
    try {
      projection = buildProjectionPlan(schema, operation, fragments);
    } catch {
      projection = undefined;
    }
    return {
      operation,
      fragments,
      plan: emptyQueryPlanExecution(),
      hasClientVariables,
      variableCoercers: hasClientVariables ? compileVariableCoercers(schema, operation) : undefined,
      ...(projection ? { projection } : {}),
      incomplete: true,
      incompleteReasons: incompleteReasons.size ? incompleteReasons : new Set([reason]),
      ...(preparedPublish.publish ? { publish: preparedPublish.publish } : {}),
    };
  }
}
