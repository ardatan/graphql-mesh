export type { JSONSelectionExtras, JSONSelectionVars } from './types.js';
export {
  joinKeyFieldFromBatchJsonSelection,
  jsonSelectionReferencesOutsideQuotes,
  topLevelJsonSelectionArgNames,
} from './refs.js';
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
export { NO_ARG_ARROW_METHODS, splitArrowMethods, applyArrowMethods } from './arrow-methods.js';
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
