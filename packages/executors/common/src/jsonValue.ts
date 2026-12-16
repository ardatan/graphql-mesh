/**
 * Set to `true` on a variable value that was built from JSON, such as the `representations` of an
 * entity fetch that a gateway makes from subgraph responses. It can't hold a file, so an executor
 * doesn't need to look through it for uploads. A `Symbol.for`, so it holds across copies of this
 * package, and `JSON.stringify` leaves it out.
 */
export const jsonValueSymbol = Symbol.for('graphql-tools.jsonValue');

/** Marks `value` in place and returns it. See {@link jsonValueSymbol}. */
export function markJsonValue<T extends object>(value: T): T {
  (value as T & { [jsonValueSymbol]?: boolean })[jsonValueSymbol] = true;
  return value;
}

/** Returns whether `value` was marked as built from JSON. See {@link jsonValueSymbol}. */
export function isJsonValue(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { [jsonValueSymbol]?: boolean })[jsonValueSymbol] === true
  );
}
