/**
 * Cheap identity for entity representations used by batch dedupe and reuse hashes.
 *
 * When a representation is `{ __typename, <oneScalar> }` and that scalar is a
 * string or number, encode as a NUL-joined string that cannot be mistaken for
 * JSON (JSON objects start with `{`). Otherwise fall back to JSON.stringify,
 * then a stable stringify for values JSON cannot handle (e.g. bigint).
 *
 * Preserve an existing `cacheKeyFn` when present (federation single-field keys
 * already return the raw scalar).
 *
 * Objects with a callable `toJSON` (own or inherited) always use serialization
 * so private state exposed only via `toJSON` is not dropped by the compact path.
 * Stable fallback preserves `Date` / `toJSON` values (passing the property key
 * or array index the same way `JSON.stringify` does). Bigint uses a tagged
 * encoding that cannot collide with JSON numbers. Non-plain objects without a
 * faithful encoding throw so callers that catch (classic merge `args`) can skip
 * hashing instead of colliding distinct values. Sparse array holes encode as
 * `null`.
 */

export function representationIdentity(
  key: unknown,
  cacheKeyFn?: ((key: any) => any) | null,
): string {
  if (cacheKeyFn != null) {
    return String(cacheKeyFn(key));
  }
  return getRepresentationIdentity(key);
}

export function getRepresentationIdentity(key: unknown): string {
  if (key !== null && typeof key === 'object' && !Array.isArray(key)) {
    // Custom toJSON can expose non-enumerable state; never take the compact path.
    if (typeof (key as { toJSON?: unknown }).toJSON === 'function') {
      return serializeRepresentation(key);
    }
    let field: string | undefined;
    const record = key as Record<string, unknown>;
    for (const prop of Object.keys(record)) {
      if (prop === '__typename') {
        continue;
      }
      if (field !== undefined) {
        return serializeRepresentation(key);
      }
      field = prop;
    }
    if (field !== undefined) {
      const typename = record.__typename;
      if (typeof typename === 'string') {
        const value = record[field];
        if (typeof value === 'string') {
          return `${typename}\0${field}\0s${value}`;
        }
        if (typeof value === 'number') {
          return `${typename}\0${field}\0n${value}`;
        }
      }
    }
  }
  return serializeRepresentation(key);
}

function serializeRepresentation(key: unknown): string {
  try {
    return JSON.stringify(key);
  } catch {
    return stableStringifyKey(key, '');
  }
}

/**
 * Stable stringify for non-JSON values (bigint) and as a last-resort fallback.
 * `propertyKey` mirrors the key `JSON.stringify` passes into `toJSON`
 * (object property name or array index as a string).
 */
function stableStringifyKey(value: unknown, propertyKey: string): string {
  if (value == null) {
    return 'null';
  }
  if (value === true) {
    return 'true';
  }
  if (value === false) {
    return 'false';
  }
  const type = typeof value;
  if (type === 'number') {
    return (value as number).toString();
  }
  if (type === 'bigint') {
    // Tag so `{ id: 1n }` cannot collide with JSON `{ "id": 1 }`.
    return `b${value as bigint}`;
  }
  if (type === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    // Array.from visits holes (as undefined -> null), matching JSON.stringify.
    // Pass the index string into nested toJSON, matching JSON.stringify.
    return `[${Array.from(value, (item, index) => stableStringifyKey(item, String(index))).join(
      ',',
    )}]`;
  }
  if (type === 'object') {
    if (value instanceof Date) {
      return JSON.stringify(value.toJSON());
    }
    const toJSON = (value as { toJSON?: (key: string) => unknown }).toJSON;
    if (typeof toJSON === 'function') {
      return stableStringifyKey(toJSON.call(value, propertyKey), '');
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw new TypeError('getRepresentationIdentity: cannot faithfully encode a non-plain object');
    }
    // Plain object (or null-proto): encode own enumerable fields.
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entryValue]) => entryValue !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(
        ([k, entryValue]) => `${stableStringifyKey(k, '')}:${stableStringifyKey(entryValue, k)}`,
      );
    return `{${entries.join(',')}}`;
  }
  return 'null';
}
