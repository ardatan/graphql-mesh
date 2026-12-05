/**
 * Runtime concrete typename for event / projected records. Kept separate from
 * a client alias that uses the response key `__typename` for a different
 * schema field (e.g. `__typename: child { id }`).
 */
export const RUNTIME_TYPENAME = Symbol.for('graphql-tools.stitch.runtimeTypename');

/** Published subscription envelope / execute rootValue for projection info. */
export const EXECUTION_ROOT = Symbol.for('graphql-tools.stitch.executionRoot');

/** Concrete type from the private stamp only (ignores aliased `__typename` strings). */
export function readStoredRuntimeTypename(value: Record<string, unknown>): string | undefined {
  const stamped = (value as Record<PropertyKey, unknown>)[RUNTIME_TYPENAME];
  return typeof stamped === 'string' ? stamped : undefined;
}

export function readRuntimeTypename(value: Record<string, unknown>): string | undefined {
  return (
    readStoredRuntimeTypename(value) ??
    (typeof value.__typename === 'string' ? value.__typename : undefined)
  );
}

export function writeRuntimeTypename(target: Record<string, unknown>, typename: string): void {
  Object.defineProperty(target, '__typename', {
    value: typename,
    writable: true,
    enumerable: true,
    configurable: true,
  });
  Object.defineProperty(target, RUNTIME_TYPENAME, {
    value: typename,
    writable: true,
    enumerable: false,
    configurable: true,
  });
}
