/**
 * Per-request backbone lifecycle on the execution context object.
 * WeakMap avoids mutating caller context with Symbols; status is GC'd with the
 * context. Prefer EXECUTING over a leftover HYDRATED when a context is reused.
 */
export enum BackboneStatus {
  EXECUTING = 'executing',
  HYDRATED = 'hydrated',
}

const backboneStatusByContext = new WeakMap<object, BackboneStatus>();

export function getBackboneStatus(context: unknown): BackboneStatus | undefined {
  if (context == null || typeof context !== 'object') {
    return undefined;
  }
  return backboneStatusByContext.get(context as object);
}

export function setBackboneStatus(context: unknown, status: BackboneStatus): void {
  if (context == null || typeof context !== 'object') {
    return;
  }
  backboneStatusByContext.set(context as object, status);
}
