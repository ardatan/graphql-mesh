export {
  isResolveToJsonSourceArgs,
  resolveToJsonSourceArgsUsesBatch,
  resolveToJsonSourceArgsUsesThis,
  joinKeyFieldFromBatchSourceArgs,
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
export { resolveToSelectionVars, applyResolveToJsonSelection } from './evaluate.js';
