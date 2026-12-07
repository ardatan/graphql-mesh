export {
  isResolveToJsonSourceArgs,
  resolveToJsonSourceArgsUsesBatch,
  resolveToJsonSourceArgsUsesThis,
  joinKeyFieldFromBatchSourceArgs,
  batchFieldPathsFromJsonSelection,
  resolveToJsonSelectionsNeedFieldArgs,
  isResolveToDottedResultSelection,
  validateResolveToJsonSourceArgsMix,
} from './detect.js';
export { remapJsonSelectionParentRefs } from './remap.js';
export {
  topLevelResultFieldMappings,
  remoteFieldPathsFromResultJsonSelection,
  nestedResultSelectionForField,
} from './result.js';
export {
  subgraphArgNamesFromJsonSelection,
  argsFromParentFromJsonSelection,
  parentPathsFromJsonSelection,
} from './paths.js';
export {
  resolveToBatchVar,
  resolveToSelectionVars,
  applyResolveToJsonSelection,
} from './evaluate.js';
