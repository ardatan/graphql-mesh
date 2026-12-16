export { executor, getBackboneExecutorBySchema } from './executor.js';
export { defaultMergedResolver } from './defaultMergedResolver.js';
export {
  buildQueryPlan,
  coalesceFetchKey,
  collapseSameSubschemaEntityFetchesForTest,
  entityBatchKey,
  expandBatchFetchForTest,
  localFieldNodeContractKey,
  mergeLocalFieldNodesForTest,
  optimizeQueryPlanForTest,
} from './queryPlanner.js';
export { executeQueryPlan } from './executeQueryPlan.js';
export {
  bindContextSelectionPathForFlattenPath,
  contextProviderParentDepth,
  fieldConfigsWithContextArguments,
  getContextProviders,
  injectContextBridgesIntoSelections,
  parseContextSelectionPath,
  readContextValue,
  resolveContextAncestor,
  typeMatchesContextProvider,
  typeNamesAlongFlattenPath,
} from './contextArguments.js';
export { isLocalField } from './localFields.js';
export { completedDataForQueryPlanPublish, projectDataToOperation } from './projectResult.js';
export { installRootProxyingResolvers, getOriginalRootResolve } from './rootProxyingResolvers.js';
export { BackboneStatus, getBackboneStatus, setBackboneStatus } from './backboneStatus.js';
export {
  type QueryPlan,
  type PlanDraftNode,
  type QueryPlanNode,
  type QueryPlanSubscriptionNode,
  type QueryPlanPublish,
  type QueryPlanPublishField,
  type QueryPlanDependencies,
  type StitchRunIf,
  type StitchRunIfClause,
  type StitchContextArgument,
  type StitchContextPathSegment,
} from './types.js';
export {
  buildQueryPlanDependencies,
  collectExecutableNodes,
  planHasCondition,
} from './planDependencies.js';
export { flattenPlanControlFlow } from './planShape.js';
export { evaluateRunIf, flattenConditionsToRunIf, orRunIf } from './runIf.js';
export {
  buildPubSubEntityResolutionMap,
  buildPubSubPublishKeyHints,
  decodePubSubPublishKeyAlias,
  encodePubSubPublishKeyAlias,
  injectPubSubPublishKeyFields,
  materializeInjectedPubSubKeys,
  projectPubSubKeyStub,
  sourceFieldsFromPubSubSelection,
  unionEntityKeySelectionSet,
  PUBSUB_PUBLISH_KEY_ALIAS_PREFIX,
  PUBSUB_PUBLISH_TYPENAME_ALIAS,
  type InjectPubSubPublishKeysResult,
  type PubSubEntityResolutionMap,
  type PubSubPublishKeyHints,
} from './pubsub/publish/keys.js';
export { stripInjectedPubSubKeys } from './pubsub/strip/injectedKeys.js';
export {
  flushQueryPlanPublish,
  mutationRootWouldNullWhole,
  runQueryPlanPublish,
} from './pubsub/publish/run.js';
export {
  getStitchPublishResult,
  prepareMutationPubSubPublishPlan,
  setStitchPublishResult,
  STITCH_PUBLISH_RESULT,
  type StitchPublishResultArgs,
  type StitchPublishResultFn,
} from './pubsub/publish/plan.js';
