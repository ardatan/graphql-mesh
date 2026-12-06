export type { JSONSelectionExtras, JSONSelectionVars } from './types.js';
export {
  applySelection,
  evalPath,
  evalMatchMethod,
  evalConnectorsVarExpr,
  lookupVar,
} from './selection.js';
export { NO_ARG_ARROW_METHODS, splitArrowMethods, applyArrowMethods } from './arrow-methods.js';

/** @deprecated Use {@link JSONSelectionExtras}. Kept for Connect transport re-exports. */
export type { JSONSelectionExtras as ConnectSelectionExtras } from './types.js';
