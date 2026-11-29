/**
 * Shared empty constructor for hot-path null-prototype result maps.
 *
 * Same pattern as graphql-tools#8610 (`CompactExecutionResultMap`): dense
 * gateway responses allocate many per-object maps; a named constructor plus
 * `Object.setPrototypeOf(..., null)` keeps null-prototype semantics while
 * giving V8 a reusable hidden class (vs `Object.create(null)`).
 *
 * Use only for per-response / per-object result bags. Request-setup maps
 * (defaults, fragments caches, one-off context shells) stay on
 * `Object.create(null)`.
 */
export const CompactResultMap = function CompactResultMap() {} as unknown as new () => object;

/** Allocate one compact null-prototype result map. */
export function createCompactResultMap(): Record<string, any> {
  return Object.setPrototypeOf(new CompactResultMap(), null) as Record<string, any>;
}
