import {
  type FragmentDefinitionNode,
  type GraphQLSchema,
  type OperationDefinitionNode,
} from 'graphql';
import { getStitchingInfo } from '../getStitchingInfo.js';
import { compileStitchPlanProgram } from './compileProgram.js';
import { buildCompletePlan } from './plan/complete/buildCompletePlan.js';
import { variablesForcingSkipIncludePresent } from './plan/complete/runIfRoot.js';
import { OVERRIDE_LABELS_CONTEXT_KEY } from './plan/constants.js';
import { stampContextAliasTemplates } from './plan/context/aliasTemplate.js';
import { stampContextFetchDocuments } from './plan/context/document.js';
import { stampContextPathBinds } from './plan/context/pathBinds.js';
import { stampDelegatedDocuments } from './plan/delegate/document.js';
import { stampFinalizeRootFields } from './plan/finalize/rootFields.js';
import { stampHydratePrograms } from './plan/hydrate/program.js';
import { stampIslandIntrospectionDocuments } from './plan/island/introspection.js';
import { buildProjectionPlan } from './plan/projection/build.js';
import { stampPublishRootFields } from './plan/publish/rootFields.js';
import type { PlanCtx } from './plan/resolveTo/deps.js';
import { buildEntityReusePlanIndex } from './plan/reuse/index.js';
import { stampLeafKeyPrograms } from './plan/selection/leafKeys.js';
import { stampReusePrograms } from './plan/selection/reuse.js';
import { stampStitchKeyInjects } from './plan/selection/stitchKeys.js';
import { stampExecuteFacts } from './plan/stampExecuteFacts.js';
import { wireNestedPlanners } from './plan/wireNestedPlanners.js';
import { buildPlanSchedule, collectExecutableHops } from './planSchedule.js';
import { prepareMutationPubSubPublishPlan } from './pubsub/publish/plan.js';
import { collectVariableDefaults } from './runIf.js';
import { EMPTY_PARALLEL, type StitchPlan } from './types.js';

export { mergeLocalFieldHopsForTest } from './plan/local/islands.js';
export { localFieldHopContractKey } from './plan/local/hopMetaMore.js';
export {
  collapseSameSubschemaEntityFetchesForTest,
  expandBatchFetchForTest,
  optimizeStitchPlanForTest,
} from './plan/optimize/optimizeCore.js';
export { coalesceFetchKey, entityBatchKey } from './plan/optimize/fetchKeys.js';
export { fieldNodeKey } from './plan/selection/fieldNodeKey.js';
export { stampSkipIncludeOntoFields } from './plan/selection/skipIncludeStamp.js';

/**
 * Build a stitch plan for one operation. Caller extracts `operation` /
 * `fragments` from the document. Variable-independent: root `@skip`/`@include`
 * become hop `runIf` gates (with plan-time vars forced so every selection stays
 * present). Progressive override uses `activeLabels` only.
 */
export function buildStitchPlan(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  fragments: Record<string, FragmentDefinitionNode>,
  activeLabels?: Iterable<string> | null,
): StitchPlan {
  const stitchingInfo = getStitchingInfo(schema);

  if (!stitchingInfo) {
    return {
      operation,
      fragments,
      root: EMPTY_PARALLEL,
      variableDefaults: collectVariableDefaults(operation, schema),
      projection: buildProjectionPlan(schema, operation, fragments),
      incomplete: true,
      incompleteReasons: new Set(['Schema is not a stitched schema']),
    };
  }

  // Named call so bundlers with sideEffects:false keep the registration.
  wireNestedPlanners();

  // Mutation `@pubsubPublish`: collect plan descriptors + inject entity keys
  // into the planning operation (hop documents). Client request doc stays as is.
  const preparedPublish = prepareMutationPubSubPublishPlan(schema, operation, fragments);
  const planningOperation = preparedPublish.planningOperation;
  const planningFragments = preparedPublish.planningFragments;

  // Subscription `@resolveTo(pubsubTopic:)` is planned as Subscription;
  // other subscription roots still fall back to schema execute in the executor.

  // Abstract / interface / union selections are planned (inline fragments on
  // root + entity hops on concrete members). Do not mark incomplete solely for
  // abstracts - Cast/Flatten gaps must fail at execute so we fix plan quality.

  // Diagnostic bag stays outside try so catch can still return it.
  const incompleteReasons = new Set<string>();
  let planCtx: PlanCtx | undefined;
  try {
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
    const plan = buildCompletePlan(planCtx);
    // Hop Fetches already carry injected selections. Keep the client operation
    // and fragments on the plan so projection never re-synthesizes inject aliases.
    plan.operation = operation;
    plan.fragments = fragments;
    // Context documents and bridge binds follow the operation execute reads.
    // Mutation pubsub planning can inject selections into the planning operation.
    if (planningOperation !== operation || planningFragments !== fragments) {
      const clientPlanCtx = { ...planCtx, operation, fragments };
      plan.root = stampHydratePrograms(
        stampDelegatedDocuments(
          stampIslandIntrospectionDocuments(
            stampStitchKeyInjects(
              stampReusePrograms(
                stampLeafKeyPrograms(
                  stampContextAliasTemplates(
                    stampContextPathBinds(
                      stampContextFetchDocuments(
                        stampExecuteFacts(plan.root, clientPlanCtx),
                        operation,
                      ),
                      operation,
                      fragments,
                    ),
                  ),
                ),
              ),
              clientPlanCtx,
            ),
            clientPlanCtx,
          ),
          clientPlanCtx,
        ),
        clientPlanCtx,
      );
      plan.publishRootFields = stampPublishRootFields(clientPlanCtx);
      plan.finalizeRootFields = stampFinalizeRootFields(clientPlanCtx);
      // Cached hops point at the pre-restamp tree. Rebuild them from the
      // root execute will walk, including the schedule and compiled program.
      plan.entityReusePlanIndex = buildEntityReusePlanIndex(plan.root);
      if (plan.hops != null) {
        const collected: NonNullable<StitchPlan['hops']> = [];
        collectExecutableHops(plan.root, collected, {});
        if (collected.length) {
          plan.hops = collected;
          plan.schedule = buildPlanSchedule(collected);
          plan.program = compileStitchPlanProgram(plan.root, plan.schedule);
        } else {
          plan.hops = undefined;
          plan.schedule = undefined;
          plan.program = undefined;
        }
      }
    }
    // Client operation projection (not the pubsub-injected planning document).
    plan.projection = buildProjectionPlan(schema, operation, fragments);
    if (preparedPublish.publish) {
      plan.publish = preparedPublish.publish;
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
      root: EMPTY_PARALLEL,
      variableDefaults: collectVariableDefaults(operation, schema),
      ...(projection ? { projection } : {}),
      incomplete: true,
      incompleteReasons: incompleteReasons.size ? incompleteReasons : new Set([reason]),
      ...(preparedPublish.publish ? { publish: preparedPublish.publish } : {}),
    };
  }
}
