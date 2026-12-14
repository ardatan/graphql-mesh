/**
 * Pick the value forwarded on a raw subgraph node.
 *
 * Prefer wire/source form for JSON and enum names. When GraphQL 17
 * `sources[].value` is a non-plain runtime object (Upload wrapper, File,
 * Promise), fall back to the coerced `parseValue` result so multipart /
 * FormData consumers still see the runtime value (same intent as classic
 * delegate / Mesh #9867).
 */
export function nodeVariableValue(wireVal: unknown, coercedVal: unknown): unknown {
  if (wireVal === undefined) {
    return coercedVal;
  }
  if (
    wireVal != null &&
    typeof wireVal === 'object' &&
    !Array.isArray(wireVal) &&
    Object.getPrototypeOf(wireVal) !== Object.prototype &&
    Object.getPrototypeOf(wireVal) !== null
  ) {
    return coercedVal !== undefined ? coercedVal : wireVal;
  }
  return wireVal;
}
