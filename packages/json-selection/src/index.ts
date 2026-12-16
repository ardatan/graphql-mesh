export type { JSONSelectionExtras, JSONSelectionVars } from './types.js';
export type {
  PubSubDirectiveArgs,
  PubSubOperationDirectiveArgs,
  PubSubSelectionOpts,
} from './pubsub-directive-args.js';
export {
  applyPubSubSelection,
  pubSubSelectionExtras,
  toPubSubTopicKey,
} from './pubsub-directive-args.js';
export { materializeBatchProxies, projectBatchVar } from './batch/project.js';
export { stableBatchArgsIdentity, stableIdLikeBatchIdentity } from './batch/identity.js';
export {
  BatchSettingsInput,
  chunkByMaxSize,
  validateBatchMaxSize,
  type BatchSettings,
} from './batch/settings.js';
export { deepGetPath } from './path/deepGet.js';
export {
  batchFieldPathsFromConnectHttp,
  collectConnectHttpMappingEntries,
  collectConnectHttpMappingStrings,
  connectHttpMappingReferencesVar,
  type ConnectHttpMapping,
  type ConnectHttpMappingEntry,
  type ConnectHttpMappingKind,
} from './connect/httpMappings.js';
export {
  batchFieldPathsFromJsonSelection,
  joinKeyFieldFromBatchJsonSelection,
  preferBatchLeafPaths,
} from './refs/batch.js';
export {
  connectSelectionOutputPaths,
  selectionIncludesOutputPath,
} from './refs/selectionOutputs.js';
export { jsonSelectionReferencesOutsideQuotes } from './refs/quotes.js';
export { topLevelJsonSelectionArgNames } from './refs/args.js';
export {
  applySelection,
  evalPath,
  evalMatchMethod,
  evalConnectorsVarExpr,
  evalConnectorsExpr,
  lookupVar,
  parseConnectorsLiteralArg,
  splitConnectorsMethodCall,
} from './selection.js';
export {
  ARROW_METHOD_HANDLERS,
  NO_ARG_ARROW_METHODS,
  applyArrowMethod,
  applyArrowMethods,
  hasArrowMethod,
  splitArrowMethods,
  type ArrowMethodContext,
  type ArrowMethodHandler,
} from './arrow-methods.js';
export {
  canStartStringLiteral,
  splitFallbackOperator,
  needsFallback,
  applyFallbackOperator,
  type FallbackOperator,
  type FallbackSplit,
} from './fallback-operators.js';
export { RESOLVE_TO_DIRECTIVE_SDL } from './resolve-to/directive-sdl.js';
export {
  normalizeResolveToArgs,
  parseResolveToCoordinate,
  type NormalizeResolveToResult,
  type ResolveToNormalizedConfig,
} from './resolve-to/normalize.js';

/** @deprecated Use {@link JSONSelectionExtras}. Kept for Connect transport re-exports. */
export type { JSONSelectionExtras as ConnectSelectionExtras } from './types.js';
