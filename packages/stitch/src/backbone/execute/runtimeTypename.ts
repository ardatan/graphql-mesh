import { isObjectType, isTypeSubTypeOf, Kind, type FieldNode, type GraphQLSchema } from 'graphql';
import { isDangerousObjectKey } from '@graphql-tools/utils';
import type { StitchTypenameInject } from '../types.js';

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

/**
 * Client alias value stashed while enumerable `__typename` is rewritten to the
 * runtime type for GraphQL.js default completion on the root-proxy path.
 */
export const CLIENT_OWNED_TYPENAME_VALUE = Symbol.for(
  'graphql-tools.stitch.clientOwnedTypenameValue',
);

/** Marks FieldNodes created by {@link createStitchTypenameField} (plan-time only). */
export const PLANNER_STITCH_TYPENAME_INJECT = Symbol.for(
  'graphql-tools.stitch.plannerStitchTypenameInject',
);

/**
 * Preferred planner-injected alias when the client already owns the
 * `__typename` response key. Actual alias may be collision-suffixed; plan
 * compiles marked fields into {@link StitchTypenameInject} for execute.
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
  // Planner inject keys are `__stitch_typename[_N]`; still guard dynamic delete.
  if (!isDangerousObjectKey(responseKey)) {
    Reflect.deleteProperty(value, responseKey);
  }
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
    // Nothing asked for the type of this object. The private keys below it are
    // only there if the subgraph returned them, so reading them is safe.
    return true;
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

/**
 * Promote plan-compiled planner typename injects onto {@link RUNTIME_TYPENAME}
 * and delete the private response keys. Does not walk GraphQL selection ASTs —
 * only the compiled {@link StitchTypenameInject} tree from planning.
 */
export function stampStitchTypenamesFromInjects(
  value: unknown,
  injects: readonly StitchTypenameInject[] | undefined,
  schema?: GraphQLSchema,
): void {
  if (value == null || typeof value !== 'object' || injects == null) {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      stampStitchTypenamesFromInjects(item, injects, schema);
    }
    return;
  }
  const obj = value as Record<string, unknown>;
  for (const node of injects) {
    if (node.children && node.responseKey === '' && node.fieldName === '') {
      if (!fragmentAppliesToValue(schema, node.typeCondition, obj)) {
        continue;
      }
      stampStitchTypenamesFromInjects(obj, node.children, schema);
      continue;
    }
    if (node.inject) {
      const injected = obj[node.responseKey];
      if (typeof injected === 'string') {
        applyPromotedTypename(obj, injected, node.responseKey);
      }
    }
    if (node.children != null && obj[node.responseKey] != null) {
      stampStitchTypenamesFromInjects(obj[node.responseKey], node.children, schema);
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
 * Root-proxy results are completed by GraphQL.js. When the client owns
 * `__typename`, default type resolution would read that alias. Rewrite the
 * enumerable key to the runtime type and stash the client value for the
 * field resolver. Wire projection returns the object to the client, so
 * callers must not use this on wire results.
 */

export function exposeRuntimeTypenameForAbstractCompletion(
  projected: Record<string, unknown>,
  runtimeName: string,
): void {
  if (!Object.prototype.hasOwnProperty.call(projected, '__typename')) {
    return;
  }
  if (!enumerableTypenameIsClientResponse(projected)) {
    return;
  }
  Object.defineProperty(projected, CLIENT_OWNED_TYPENAME_VALUE, {
    value: projected.__typename,
    writable: true,
    enumerable: false,
    configurable: true,
  });
  Object.defineProperty(projected, '__typename', {
    value: runtimeName,
    writable: true,
    enumerable: true,
    configurable: true,
  });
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

export type MergeRuntimeTypenameOptions = {
  /**
   * After `mergeDeep` already combined object-valued client `__typename`
   * children, keep the rebuilt value on `target` and only restore ownership /
   * runtime symbols. Entity merge paths omit this so incoming object children
   * are still merged into `target.__typename`.
   */
  preserveMergedClientTypename?: boolean;
};

/**
 * Recursively merge client-owned `__typename` payload values (nested objects
 * and index-aligned arrays). Shallow object spread drops nested keys and turns
 * arrays into plain objects. Rebuilt objects restore `RUNTIME_TYPENAME` /
 * `CLIENT_OWNED_TYPENAME_KEY` from both sides (spread cannot copy symbols).
 * Dangerous keys (`__proto__`, etc.) are skipped like `mergeDeep`.
 */
function mergeClientOwnedTypenameValues(target: unknown, source: unknown): unknown {
  if (Array.isArray(target) && Array.isArray(source)) {
    const length = Math.max(target.length, source.length);
    const out: unknown[] = new Array(length);
    for (let i = 0; i < length; i++) {
      if (i >= target.length) {
        out[i] = source[i];
      } else if (i >= source.length) {
        out[i] = target[i];
      } else if (
        target[i] != null &&
        typeof target[i] === 'object' &&
        source[i] != null &&
        typeof source[i] === 'object'
      ) {
        if (!Array.isArray(target[i]) && !Array.isArray(source[i])) {
          const lt = readRuntimeTypename(target[i] as Record<string, unknown>);
          const rt = readRuntimeTypename(source[i] as Record<string, unknown>);
          if (lt != null && rt != null && lt !== rt) {
            // Same first-writer guard as shareable list merge.
            out[i] = target[i];
            continue;
          }
        }
        out[i] = mergeClientOwnedTypenameValues(target[i], source[i]);
      } else {
        out[i] = source[i];
      }
    }
    return out;
  }
  if (
    target != null &&
    typeof target === 'object' &&
    !Array.isArray(target) &&
    source != null &&
    typeof source === 'object' &&
    !Array.isArray(source)
  ) {
    const left = target as Record<string, unknown>;
    const right = source as Record<string, unknown>;
    const out: Record<string, unknown> = { ...left };
    for (const key of Object.keys(right)) {
      if (isDangerousObjectKey(key)) {
        continue;
      }
      if (
        Object.prototype.hasOwnProperty.call(out, key) &&
        out[key] != null &&
        typeof out[key] === 'object' &&
        right[key] != null &&
        typeof right[key] === 'object'
      ) {
        out[key] = mergeClientOwnedTypenameValues(out[key], right[key]);
      } else if (
        key === '__typename' &&
        enumerableTypenameIsClientResponse(left) &&
        !enumerableTypenameIsClientResponse(right)
      ) {
        // Nested client alias must survive a canonical `__typename` from the
        // other side. Symbols restored after the merge do not put the value back.
        continue;
      } else {
        out[key] = right[key];
      }
    }
    // Object spread drops non-enumerable symbols — restore from both sides
    // (right wins when both stamped a runtime typename).
    copyRuntimeTypenameMeta(left, out);
    copyRuntimeTypenameMeta(right, out);
    return out;
  }
  return source;
}

/**
 * Merge runtime typename metadata from `source` onto `target`, preserving any
 * client-owned (or non-string) enumerable `__typename` response value.
 */
export function mergeRuntimeTypenameFrom(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  resolvedRuntime?: string | undefined,
  options?: MergeRuntimeTypenameOptions,
): void {
  // Trust a planner/entity stamp or an explicit merge winner. Do not promote an
  // unmarked enumerable `__typename` into RUNTIME_TYPENAME: abstract membership
  // checks must still apply, and a client-owned key must not become the type.
  const runtime =
    (typeof resolvedRuntime === 'string' ? resolvedRuntime : undefined) ??
    readStoredRuntimeTypename(source);

  if (enumerableTypenameIsClientResponse(source)) {
    const bothObjects =
      Object.prototype.hasOwnProperty.call(target, '__typename') &&
      target.__typename != null &&
      typeof target.__typename === 'object' &&
      source.__typename != null &&
      typeof source.__typename === 'object';
    if (bothObjects && options?.preserveMergedClientTypename) {
      // Metadata-restore path: mergeDeep already combined children on target.
    } else if (bothObjects) {
      // Entity path: recursively merge object/list-valued client `__typename`.
      Object.defineProperty(target, '__typename', {
        value: mergeClientOwnedTypenameValues(target.__typename, source.__typename),
        writable: true,
        enumerable: true,
        configurable: true,
      });
    } else {
      Object.defineProperty(target, '__typename', {
        value: source.__typename,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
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
