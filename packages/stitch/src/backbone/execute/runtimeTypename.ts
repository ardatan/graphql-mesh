import {
  isObjectType,
  isTypeSubTypeOf,
  Kind,
  type DirectiveNode,
  type FieldNode,
  type GraphQLSchema,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import type { VariableValues } from '@graphql-tools/utils';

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
export const CLIENT_OWNED_TYPENAME_KEY = Symbol.for('graphql-tools.stitch.clientOwnedTypenameKey');

/** Marks FieldNodes created by {@link createStitchTypenameField}. */
export const PLANNER_STITCH_TYPENAME_INJECT = Symbol.for(
  'graphql-tools.stitch.plannerStitchTypenameInject',
);

/**
 * Preferred planner-injected alias when the client already owns the
 * `__typename` response key. Actual alias may be collision-suffixed; only
 * promote/delete when the matching FieldNode is planner-marked.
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

export function createStitchTypenameField(
  responseKey: string = STITCH_TYPENAME_RESPONSE_KEY,
): FieldNode {
  return markPlannerStitchTypenameInject({
    kind: Kind.FIELD,
    alias: { kind: Kind.NAME, value: responseKey },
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

function fragmentAppliesToValue(
  schema: GraphQLSchema | undefined,
  typeCondition: string | undefined,
  obj: Record<string, unknown>,
): boolean {
  if (typeCondition == null) {
    return true;
  }
  const runtimeName = readRuntimeTypename(obj);
  if (typeof runtimeName !== 'string') {
    // Typed fragment without a known runtime type must not consume sibling
    // member selections (e.g. promote another member's client alias).
    return false;
  }
  if (runtimeName === typeCondition) {
    return true;
  }
  if (schema == null) {
    return false;
  }
  const runtime = schema.getType(runtimeName);
  const condition = schema.getType(typeCondition);
  return (
    runtime != null &&
    condition != null &&
    isObjectType(runtime) &&
    isTypeSubTypeOf(schema, runtime, condition)
  );
}

function hasSkipOrInclude(dirs: readonly DirectiveNode[] | undefined): boolean {
  if (dirs == null || dirs.length === 0) {
    return false;
  }
  for (const d of dirs) {
    const n = d.name.value;
    if (n === 'skip' || n === 'include') {
      return true;
    }
  }
  return false;
}

/**
 * Planner injects are unconditional top-level fields. Skip gated selections so
 * a non-applicable `@include`/`@skip` branch cannot promote or delete client
 * properties. (Avoids evaluating directives against coerced VariableValues.)
 */
function selectionIsIncluded(selection: SelectionNode): boolean {
  if (selection.kind !== Kind.FIELD && selection.kind !== Kind.INLINE_FRAGMENT) {
    return true;
  }
  return !hasSkipOrInclude(selection.directives);
}

export type StampStitchTypenameOptions = {
  schema?: GraphQLSchema;
  /** Reserved for callers that already thread request variables; unused for gates. */
  variableValues?: VariableValues | Record<string, unknown>;
};

/**
 * Promote planner-marked `__stitch_typename` aliases from `selectionSet` onto
 * {@link RUNTIME_TYPENAME}. Client fields that merely spell the same response
 * key are left alone. Typed / gated selections only apply when they match.
 */
export function stampStitchTypenamesFromSelection(
  value: unknown,
  selectionSet: SelectionSetNode | undefined,
  options?: StampStitchTypenameOptions,
): void {
  if (value == null || typeof value !== 'object' || selectionSet == null) {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      stampStitchTypenamesFromSelection(item, selectionSet, options);
    }
    return;
  }
  const obj = value as Record<string, unknown>;
  const schema = options?.schema;
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      if (!selectionIsIncluded(sel)) {
        continue;
      }
      const responseKey = sel.alias?.value ?? sel.name.value;
      if (isMarkedPlannerStitchTypenameInject(sel)) {
        const injected = obj[responseKey];
        if (typeof injected === 'string') {
          applyPromotedTypename(obj, injected, responseKey);
        }
      }
      if (sel.selectionSet != null && obj[responseKey] != null) {
        stampStitchTypenamesFromSelection(obj[responseKey], sel.selectionSet, options);
      }
      continue;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT && sel.selectionSet != null) {
      if (!selectionIsIncluded(sel)) {
        continue;
      }
      if (!fragmentAppliesToValue(schema, sel.typeCondition?.name.value, obj)) {
        continue;
      }
      stampStitchTypenamesFromSelection(obj, sel.selectionSet, options);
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
    (typeof value.__typename === 'string' && !enumerableTypenameIsClientOwned(value)
      ? value.__typename
      : undefined)
  );
}

/** True when enumerable `__typename` is a client field, not stitch metadata. */
export function enumerableTypenameIsClientOwned(value: Record<string, unknown>): boolean {
  return (value as Record<PropertyKey, unknown>)[CLIENT_OWNED_TYPENAME_KEY] === true;
}

/**
 * True when enumerable `__typename` must be preserved as a client response
 * value (marked client-owned, or a non-string scalar under that key).
 */
export function enumerableTypenameIsClientResponse(value: Record<string, unknown>): boolean {
  if (!Object.prototype.hasOwnProperty.call(value, '__typename')) {
    return false;
  }
  if (enumerableTypenameIsClientOwned(value)) {
    return true;
  }
  return typeof value.__typename !== 'string';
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

/**
 * Merge runtime typename metadata from `source` onto `target`, preserving any
 * client-owned (or non-string) enumerable `__typename` response value.
 */
export function mergeRuntimeTypenameFrom(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  resolvedRuntime?: string | undefined,
): void {
  const runtime =
    (typeof resolvedRuntime === 'string' ? resolvedRuntime : undefined) ??
    readStoredRuntimeTypename(source) ??
    (!enumerableTypenameIsClientResponse(source) && typeof source.__typename === 'string'
      ? source.__typename
      : undefined);

  if (enumerableTypenameIsClientResponse(source)) {
    Object.defineProperty(target, '__typename', {
      value: source.__typename,
      writable: true,
      enumerable: true,
      configurable: true,
    });
    Object.defineProperty(target, CLIENT_OWNED_TYPENAME_KEY, {
      value: true,
      writable: true,
      enumerable: false,
      configurable: true,
    });
  }

  if (typeof runtime === 'string') {
    Object.defineProperty(target, RUNTIME_TYPENAME, {
      value: runtime,
      writable: true,
      enumerable: false,
      configurable: true,
    });
    if (!enumerableTypenameIsClientOwned(target)) {
      target.__typename = runtime;
    }
  } else {
    copyRuntimeTypenameMeta(source, target);
  }
}
