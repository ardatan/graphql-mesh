/**
 * Runtime concrete typename for event / projected records. Kept separate from
 * a client alias that uses the response key `__typename` for a different
 * schema field (e.g. `__typename: child { id }`).
 */
export const RUNTIME_TYPENAME = Symbol.for('graphql-tools.stitch.runtimeTypename');

/**
 * Set when {@link promoteStitchTypename} finds a planner `__stitch_typename`
 * alias beside an existing enumerable `__typename` (client owns that key).
 */
export const CLIENT_OWNED_TYPENAME_KEY = Symbol.for(
  'graphql-tools.stitch.clientOwnedTypenameKey',
);

/**
 * Planner-injected alias when the client already owns the `__typename` response
 * key (for example `__typename: id`). Subgraph returns the real type under this
 * key; execute stamps {@link RUNTIME_TYPENAME} and drops the enumerable alias
 * so it never reaches the client projection.
 */
export const STITCH_TYPENAME_RESPONSE_KEY = '__stitch_typename';

/** Concrete type from the private stamp only (ignores aliased `__typename` strings). */
export function readStoredRuntimeTypename(value: Record<string, unknown>): string | undefined {
  const stamped = (value as Record<PropertyKey, unknown>)[RUNTIME_TYPENAME];
  return typeof stamped === 'string' ? stamped : undefined;
}

/**
 * Promote a planner `__stitch_typename` alias onto {@link RUNTIME_TYPENAME}.
 * Leaves a client-owned enumerable `__typename` untouched.
 */
export function promoteStitchTypename(value: Record<string, unknown>): void {
  const injected = value[STITCH_TYPENAME_RESPONSE_KEY];
  if (typeof injected !== 'string') {
    return;
  }
  const clientOwnsKey = Object.prototype.hasOwnProperty.call(value, '__typename');
  Object.defineProperty(value, RUNTIME_TYPENAME, {
    value: injected,
    writable: true,
    enumerable: false,
    configurable: true,
  });
  if (clientOwnsKey) {
    Object.defineProperty(value, CLIENT_OWNED_TYPENAME_KEY, {
      value: true,
      writable: true,
      enumerable: false,
      configurable: true,
    });
  } else {
    Object.defineProperty(value, '__typename', {
      value: injected,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
  delete value[STITCH_TYPENAME_RESPONSE_KEY];
}

/** Walk composites and promote any `__stitch_typename` aliases in place. */
export function stampStitchTypenamesInPlace(value: unknown): void {
  if (value == null || typeof value !== 'object') {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      stampStitchTypenamesInPlace(item);
    }
    return;
  }
  const obj = value as Record<string, unknown>;
  promoteStitchTypename(obj);
  for (const key of Object.keys(obj)) {
    if (key === '__typename' || key === STITCH_TYPENAME_RESPONSE_KEY) {
      continue;
    }
    stampStitchTypenamesInPlace(obj[key]);
  }
}

export function readRuntimeTypename(value: Record<string, unknown>): string | undefined {
  promoteStitchTypename(value);
  return (
    readStoredRuntimeTypename(value) ??
    (typeof value.__typename === 'string' ? value.__typename : undefined)
  );
}

/** True when enumerable `__typename` is a client field, not stitch metadata. */
export function enumerableTypenameIsClientOwned(value: Record<string, unknown>): boolean {
  promoteStitchTypename(value);
  return (value as Record<PropertyKey, unknown>)[CLIENT_OWNED_TYPENAME_KEY] === true;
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

/**
 * Merge an entity/subgraph typename onto a parent without clobbering a
 * client-owned enumerable `__typename` response key.
 */
export function assignMergedRuntimeTypename(
  parent: Record<string, unknown>,
  nextTypename: string | undefined,
): void {
  if (typeof nextTypename !== 'string') {
    return;
  }
  promoteStitchTypename(parent);
  Object.defineProperty(parent, RUNTIME_TYPENAME, {
    value: nextTypename,
    writable: true,
    enumerable: false,
    configurable: true,
  });
  if (!enumerableTypenameIsClientOwned(parent)) {
    parent.__typename = nextTypename;
  }
}
