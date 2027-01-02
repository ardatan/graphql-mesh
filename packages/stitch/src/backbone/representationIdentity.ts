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
        // Compact encoding uses NUL separators — fall back when typename or
        // field name embeds NUL so `{ 'a\0sb': 'X' }` ≠ `{ a: 'b\0sX' }`.
        if (typename.includes('\0') || field.includes('\0')) {
          return serializeRepresentation(key);
        }
        if (typeof value === 'string') {
          // Length-prefix the field name so adjacent scalars cannot forge it.
          return `${typename}\0${field.length}:${field}\0s${value}`;
        }
        if (typeof value === 'number') {
          return `${typename}\0${field.length}:${field}\0n${value}`;
        }
      }
    }
  }
  return serializeRepresentation(key);
}

type CacheKeyFn = (key: any) => any;

/**
 * One cache key function for entry points that share a batch but have different functions.
 *
 * A function made for one key can give the same result for every other key, and comparing the
 * fields of a key misses state that only the configured function reads, for example in a `Map`.
 * So two keys are equal only when they come from entry points with the same function, and both
 * that function and the comparison of the fields say so.
 */
export function createSharedCacheKeyFn(cacheKeyFns: ReadonlyArray<CacheKeyFn | null | undefined>): {
  cacheKeyFn: CacheKeyFn;
  /** Must run for each key before `cacheKeyFn` does. */
  rememberKey: (key: unknown, cacheKeyFn: CacheKeyFn | null | undefined) => void;
} {
  const distinct = [...new Set(cacheKeyFns)];
  const cacheKeyFnByKey = new WeakMap<object, CacheKeyFn>();
  // DataLoader compares symbol and object cache keys by identity. Encoding a
  // symbol as its description, or an object by its fields, makes two keys equal
  // when the loader would keep them apart.
  const tokens = new WeakMap<object | symbol, string>();
  let nextToken = 0;
  const identityToken = (value: object | symbol): string => {
    if (typeof value === 'symbol') {
      // Registered symbols cannot be weak keys, and their registry key identifies them.
      const registered = Symbol.keyFor(value);
      if (registered !== undefined) {
        return `r${registered}`;
      }
    }
    let token = tokens.get(value);
    if (token == null) {
      token = `i${++nextToken}`;
      tokens.set(value, token);
    }
    return token;
  };
  return {
    rememberKey(key, cacheKeyFn) {
      if (cacheKeyFn == null) {
        return;
      }
      for (const single of Array.isArray(key) ? key : [key]) {
        if (isObjectLike(single)) {
          cacheKeyFnByKey.set(single, cacheKeyFn);
        }
      }
    },
    cacheKeyFn(key) {
      if (typeof key === 'symbol') {
        return `\0symbol:${identityToken(key)}`;
      }
      const own = isObjectLike(key) ? cacheKeyFnByKey.get(key) : undefined;
      if (own == null) {
        return getRepresentationIdentity(key);
      }
      let identity = unencodableIds.get(key);
      if (identity == null) {
        try {
          identity = getRepresentationIdentity(key);
        } catch {
          // The configured function can read keys that cannot be serialized.
          identity = uniqueUnencodableIdentity(key);
        }
      }
      const cacheKey = own(key);
      const encoded =
        isObjectLike(cacheKey) || typeof cacheKey === 'symbol'
          ? identityToken(cacheKey)
          : `${typeof cacheKey}:${String(cacheKey)}`;
      return `${distinct.indexOf(own)}:${encoded.length}:${encoded}${identity}`;
    },
  };
}

function isObjectLike(value: unknown): value is object {
  return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

/** Distinct identity per object when JSON/stable encoding cannot represent it. */
const unencodableIds = new WeakMap<object, string>();
let unencodableSeq = 0;

function uniqueUnencodableIdentity(key: object): string {
  let id = unencodableIds.get(key);
  if (id == null) {
    id = `\0unencodable:${++unencodableSeq}`;
    unencodableIds.set(key, id);
  }
  return id;
}

function serializeRepresentation(key: unknown): string {
  try {
    const json = JSON.stringify(key);
    if (typeof json === 'string') {
      return json;
    }
  } catch {
    // JSON threw (bigint, circular, …) — stable may still encode, or throw for
    // non-plain objects so classic merge `args` callers can skip hashing.
    return stableStringifyKey(key, '', []);
  }
  // `toJSON` returning `undefined` makes stringify return undefined (no throw).
  // Batch dedupe needs a per-object identity; reuse of the same object is stable.
  if (key !== null && typeof key === 'object') {
    return uniqueUnencodableIdentity(key);
  }
  throw new TypeError('getRepresentationIdentity: cannot encode key');
}

/**
 * Stable stringify for non-JSON values (bigint) and as a last-resort fallback.
 * `propertyKey` mirrors the key `JSON.stringify` passes into `toJSON`
 * (object property name or array index as a string).
 */
function stableStringifyKey(value: unknown, propertyKey: string, path: object[]): string {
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
  if (type !== 'object') {
    return 'null';
  }
  const object = value as object;
  if (path.includes(object)) {
    throw new TypeError('getRepresentationIdentity: cannot encode a cyclic key');
  }
  path.push(object);
  try {
    return stringifyObject(object, propertyKey, path);
  } finally {
    path.pop();
  }
}

function stringifyObject(value: object, propertyKey: string, path: object[]): string {
  if (Array.isArray(value)) {
    // Array.from visits holes (as undefined -> null), matching JSON.stringify.
    // Pass the index string into nested toJSON, matching JSON.stringify.
    return `[${Array.from(value, (item, index) =>
      stableStringifyKey(item, String(index), path),
    ).join(',')}]`;
  }
  if (value instanceof Date) {
    return JSON.stringify(value.toJSON());
  }
  const toJSON = (value as { toJSON?: (key: string) => unknown }).toJSON;
  if (typeof toJSON === 'function') {
    const encoded = toJSON.call(value, propertyKey);
    if (encoded === undefined) {
      throw new TypeError('getRepresentationIdentity: toJSON returned undefined');
    }
    return stableStringifyKey(encoded, '', path);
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
      ([k, entryValue]) =>
        `${stableStringifyKey(k, '', path)}:${stableStringifyKey(entryValue, k, path)}`,
    );
  return `{${entries.join(',')}}`;
}
