import { Kind, type FieldNode, type SelectionSetNode } from 'graphql';

/**
 * Runtime concrete typename for event / projected records. Kept separate from
 * a client alias that uses the response key `__typename` for a different
 * schema field (e.g. `__typename: child { id }`).
 */
export const RUNTIME_TYPENAME = Symbol.for('graphql-tools.stitch.runtimeTypename');

/**
 * Set when a planner-injected `__stitch_typename` was promoted beside an
 * existing enumerable `__typename` (client owns that key).
 */
export const CLIENT_OWNED_TYPENAME_KEY = Symbol.for(
  'graphql-tools.stitch.clientOwnedTypenameKey',
);

/** Marks FieldNodes created by {@link createStitchTypenameField}. */
export const PLANNER_STITCH_TYPENAME_INJECT = Symbol.for(
  'graphql-tools.stitch.plannerStitchTypenameInject',
);

/**
 * Planner-injected alias when the client already owns the `__typename` response
 * key. Only promote/delete this key when the matching FieldNode is planner-marked.
 */
export const STITCH_TYPENAME_RESPONSE_KEY = '__stitch_typename';

export function markPlannerStitchTypenameInject(field: FieldNode): FieldNode {
  (field as FieldNode & { [PLANNER_STITCH_TYPENAME_INJECT]?: true })[
    PLANNER_STITCH_TYPENAME_INJECT
  ] = true;
  return field;
}

export function isMarkedPlannerStitchTypenameInject(field: FieldNode): boolean {
  return (
    (field as FieldNode & { [PLANNER_STITCH_TYPENAME_INJECT]?: true })[
      PLANNER_STITCH_TYPENAME_INJECT
    ] === true
  );
}

export function createStitchTypenameField(): FieldNode {
  return markPlannerStitchTypenameInject({
    kind: Kind.FIELD,
    alias: { kind: Kind.NAME, value: STITCH_TYPENAME_RESPONSE_KEY },
    name: { kind: Kind.NAME, value: '__typename' },
  });
}

/** Concrete type from the private stamp only (ignores aliased `__typename` strings). */
export function readStoredRuntimeTypename(value: Record<string, unknown>): string | undefined {
  const stamped = (value as Record<PropertyKey, unknown>)[RUNTIME_TYPENAME];
  return typeof stamped === 'string' ? stamped : undefined;
}

function applyPromotedTypename(
  value: Record<string, unknown>,
  injected: string,
  responseKey: string,
): void {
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
  delete value[responseKey];
}

/**
 * Promote planner-marked `__stitch_typename` aliases from `selectionSet` onto
 * {@link RUNTIME_TYPENAME}. Client fields that merely spell the same response
 * key are left alone.
 */
export function stampStitchTypenamesFromSelection(
  value: unknown,
  selectionSet: SelectionSetNode | undefined,
): void {
  if (value == null || typeof value !== 'object' || selectionSet == null) {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      stampStitchTypenamesFromSelection(item, selectionSet);
    }
    return;
  }
  const obj = value as Record<string, unknown>;
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      const responseKey = sel.alias?.value ?? sel.name.value;
      if (isMarkedPlannerStitchTypenameInject(sel)) {
        const injected = obj[responseKey];
        if (typeof injected === 'string') {
          applyPromotedTypename(obj, injected, responseKey);
        }
      }
      if (sel.selectionSet != null && obj[responseKey] != null) {
        stampStitchTypenamesFromSelection(obj[responseKey], sel.selectionSet);
      }
      continue;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT && sel.selectionSet != null) {
      stampStitchTypenamesFromSelection(obj, sel.selectionSet);
    }
  }
}

/** Copy runtime typename symbols across mergeDeep / object spreads. */
export function copyRuntimeTypenameMeta(
  from: Record<string, unknown> | null | undefined,
  to: Record<string, unknown>,
): void {
  if (from == null) {
    return;
  }
  const stored = readStoredRuntimeTypename(from);
  if (stored != null) {
    Object.defineProperty(to, RUNTIME_TYPENAME, {
      value: stored,
      writable: true,
      enumerable: false,
      configurable: true,
    });
  }
  if ((from as Record<PropertyKey, unknown>)[CLIENT_OWNED_TYPENAME_KEY] === true) {
    Object.defineProperty(to, CLIENT_OWNED_TYPENAME_KEY, {
      value: true,
      writable: true,
      enumerable: false,
      configurable: true,
    });
  }
}

export function readRuntimeTypename(value: Record<string, unknown>): string | undefined {
  return (
    readStoredRuntimeTypename(value) ??
    (typeof value.__typename === 'string' ? value.__typename : undefined)
  );
}

/** True when enumerable `__typename` is a client field, not stitch metadata. */
export function enumerableTypenameIsClientOwned(value: Record<string, unknown>): boolean {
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
