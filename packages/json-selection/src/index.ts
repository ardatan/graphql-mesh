export type { JSONSelectionExtras, JSONSelectionVars } from './types.js';
export type { PubSubDirectiveArgs, PubSubOperationDirectiveArgs } from './pubsub-directive-args.js';
export {
  applyPubSubSelection,
  pubSubSelectionExtras,
  toPubSubTopicKey,
} from './pubsub-directive-args.js';
export { projectBatchVar, resolveToBatchVar } from './batch/index.js';
export {
  batchFieldPathsFromJsonSelection,
  joinKeyFieldFromBatchJsonSelection,
  jsonSelectionReferencesOutsideQuotes,
  topLevelJsonSelectionArgNames,
} from './refs/index.js';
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

/** @deprecated Use {@link JSONSelectionExtras}. Kept for Connect transport re-exports. */
export type { JSONSelectionExtras as ConnectSelectionExtras } from './types.js';
