export { executor, getBackboneExecutorBySchema } from './executor.js';
export { defaultMergedResolver } from './defaultMergedResolver.js';
export {
  buildStitchPlan,
  coalesceFetchKey,
  collapseSameSubschemaEntityFetchesForTest,
  entityBatchKey,
  expandBatchFetchForTest,
  localFieldHopContractKey,
  mergeLocalFieldHopsForTest,
  optimizeStitchPlanForTest,
} from './buildStitchPlan.js';
export { executeStitchPlan } from './executeStitchPlan.js';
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
export { projectDataToOperation } from './projectResult.js';
export { installRootProxyingResolvers, getOriginalRootResolve } from './rootProxyingResolvers.js';
export { BackboneStatus, getBackboneStatus, setBackboneStatus } from './backboneStatus.js';
export {
  type StitchPlan,
  type StitchPlanNode,
  type StitchPlanPublish,
  type StitchPlanPublishField,
  type StitchPlanSchedule,
  type StitchRunIf,
  type StitchRunIfClause,
  type StitchContextArgument,
  type StitchContextPathSegment,
} from './types.js';
export { buildPlanSchedule, collectExecutableHops, planHasCondition } from './planSchedule.js';
export { flattenPlanControlFlow } from './planShape.js';
export { evaluateRunIf, flattenConditionsToRunIf, orRunIf } from './runIf.js';
export {
  buildPubSubEntityResolutionMap,
  buildPubSubPublishKeyHints,
  decodePubSubPublishKeyAlias,
  encodePubSubPublishKeyAlias,
  injectPubSubPublishKeyFields,
  materializeInjectedPubSubKeys,
  preparePubSubPublishRequest,
  projectPubSubKeyStub,
  sourceFieldsFromPubSubSelection,
  unionEntityKeySelectionSet,
  PUBSUB_PUBLISH_KEY_ALIAS_PREFIX,
  PUBSUB_PUBLISH_TYPENAME_ALIAS,
  type InjectPubSubPublishKeysResult,
  type PubSubEntityResolutionMap,
  type PubSubPublishKeyHints,
} from './plan/pubsubPublishKeys.js';
export { stripInjectedPubSubKeys } from './execute/stripInjectedPubsubKeys.js';
export {
  isStitchPublishDone,
  markStitchPublishDone,
  runStitchPlanPublish,
} from './execute/pubsubPublish.js';
export {
  prepareMutationPubSubPublishPlan,
  STITCH_PUBLISH_DONE,
  STITCH_PUBLISH_RESULT,
  type StitchPublishResultArgs,
  type StitchPublishResultFn,
} from './plan/pubsubPublishPlan.js';
