import {
  FIELD_SUBSCHEMA_MAP_SYMBOL as FIELD_SUBSCHEMA_MAP_SYMBOL_IMPORT,
  OBJECT_SUBSCHEMA_SYMBOL as OBJECT_SUBSCHEMA_SYMBOL_IMPORT,
  UNPATHED_ERRORS_SYMBOL as UNPATHED_ERRORS_SYMBOL_IMPORT,
} from '@graphql-tools/delegate';
import { isDangerousObjectKey as isDangerousObjectKeyImport } from '@graphql-tools/utils';
import { copyPlanResolvedFields as copyPlanResolvedFieldsImport } from '../planResolvedFields.js';
import { STITCH_KEY_VALUES as STITCH_KEY_VALUES_IMPORT } from '../stitchKeyAlias.js';
import type { BackboneExecutionContext, PathSegment } from '../types.js';

const FIELD_SUBSCHEMA_MAP_SYMBOL = FIELD_SUBSCHEMA_MAP_SYMBOL_IMPORT;
const OBJECT_SUBSCHEMA_SYMBOL = OBJECT_SUBSCHEMA_SYMBOL_IMPORT;
const UNPATHED_ERRORS_SYMBOL = UNPATHED_ERRORS_SYMBOL_IMPORT;
const STITCH_KEY_VALUES = STITCH_KEY_VALUES_IMPORT;
const isDangerousObjectKey = isDangerousObjectKeyImport;

const hasOwn = Object.hasOwn;

/** A `__proto__` path segment only follows an own response field, never the prototype. */
export function ownSegment(value: any, segment: string): any {
  return hasOwn(value, segment) ? value[segment] : undefined;
}
const copyPlanResolvedFields = copyPlanResolvedFieldsImport;

function copyStitchKeyValues(from: object, to: object): void {
  if (!Object.prototype.hasOwnProperty.call(from, STITCH_KEY_VALUES)) {
    return;
  }
  const map = (from as Record<PropertyKey, unknown>)[STITCH_KEY_VALUES];
  if (map == null || typeof map !== 'object') {
    return;
  }
  Object.defineProperty(to, STITCH_KEY_VALUES, {
    value: { ...(map as Record<string, unknown>) },
    writable: true,
    configurable: true,
    enumerable: false,
  });
}

export type ParentWithGatewayPath = {
  parent: Record<string, any>;
  gatewayPath: Array<string | number>;
};

export function collectEntitiesAtPath(data: any, path: PathSegment[]): Array<Record<string, any>> {
  const out: Array<Record<string, any>> = [];
  collectEntityOnly(data, path, 0, out);
  return out;
}

/**
 * Like {@link collectEntitiesAtPath} but retains each entity's concrete gateway
 * path (with list indices) for error remapping on batched merges.
 *
 * Pass `promoteScalars: false` for read-only walks (lean error-path maps) so a
 * non-null scalar sibling is not replaced with `{}`. Parent hydration for
 * Fetch still uses the default promote path (scalar id stubs become objects).
 */
export function collectEntitiesAtPathWithPaths(
  data: any,
  path: PathSegment[],
  out: Array<{ entity: Record<string, any>; gatewayPath: Array<string | number> }> = [],
  promoteScalars = true,
): Array<{ entity: Record<string, any>; gatewayPath: Array<string | number> }> {
  const gatewayPath: PathSegment[] = [];
  collectWithMutablePath(data, path, 0, gatewayPath, out, promoteScalars);
  return out;
}

const NO_ANCESTORS: object[] = [];

export function collectEntitiesWithAncestorsAtPath(
  data: any,
  path: PathSegment[],
  needAncestors = true,
): Array<{ entity: Record<string, any>; ancestors: object[]; gatewayPath: PathSegment[] }> {
  const out: Array<{
    entity: Record<string, any>;
    ancestors: object[];
    gatewayPath: PathSegment[];
  }> = [];
  const gatewayPath: PathSegment[] = [];
  const ancestors: object[] = [];
  collectWithAncestors(data, path, 0, gatewayPath, ancestors, needAncestors, out);
  return out;
}

/**
 * Entity-only walk: no gatewayPath / ancestor frames. Used by BatchFetch parent
 * collection where list indices are not needed for error remap.
 */
function collectEntityOnly(
  value: any,
  path: PathSegment[],
  depth: number,
  out: Array<Record<string, any>>,
): void {
  if (value == null) {
    return;
  }
  if (depth === path.length) {
    if (typeof value === 'object') {
      out.push(value as Record<string, any>);
    }
    return;
  }
  const segment = path[depth]!;
  if (typeof segment === 'number') {
    if (Array.isArray(value)) {
      collectEntityOnly(value[segment], path, depth + 1, out);
    }
    return;
  }
  const next = segment === '__proto__' ? ownSegment(value, segment) : value[segment];
  if (Array.isArray(next)) {
    pushListEntities(next, path, depth + 1, out);
  } else if (next != null && typeof next === 'object') {
    collectEntityOnly(next, path, depth + 1, out);
  } else if (
    next != null &&
    typeof value === 'object' &&
    typeof segment === 'string' &&
    !isDangerousObjectKey(segment)
  ) {
    const promoted: Record<string, any> = {};
    value[segment] = promoted;
    collectEntityOnly(promoted, path, depth + 1, out);
  }
}

function pushListEntities(
  arr: readonly unknown[],
  path: PathSegment[],
  depth: number,
  out: Array<Record<string, any>>,
): void {
  for (let index = 0; index < arr.length; index++) {
    const el = arr[index];
    if (Array.isArray(el)) {
      pushListEntities(el, path, depth, out);
    } else if (el != null && typeof el === 'object') {
      collectEntityOnly(el, path, depth, out);
    }
  }
}

/**
 * Path-retaining walk with one mutable path stack. Segments are pushed/popped
 * so intermediate nodes do not allocate `[...path, seg]` arrays.
 */
function collectWithMutablePath(
  value: any,
  path: PathSegment[],
  depth: number,
  gatewayPath: PathSegment[],
  out: Array<{ entity: Record<string, any>; gatewayPath: Array<string | number> }>,
  promoteScalars: boolean,
): void {
  if (value == null) {
    return;
  }
  if (depth === path.length) {
    if (typeof value === 'object') {
      out.push({
        entity: value as Record<string, any>,
        gatewayPath: gatewayPath.slice(),
      });
    }
    return;
  }
  const segment = path[depth]!;
  if (typeof segment === 'number') {
    if (Array.isArray(value)) {
      const el = value[segment];
      if (el != null) {
        gatewayPath.push(segment);
        collectWithMutablePath(el, path, depth + 1, gatewayPath, out, promoteScalars);
        gatewayPath.pop();
      }
    }
    return;
  }
  const next = segment === '__proto__' ? ownSegment(value, segment) : value[segment];
  if (Array.isArray(next)) {
    gatewayPath.push(segment);
    pushListWithMutablePath(next, path, depth + 1, gatewayPath, out, promoteScalars);
    gatewayPath.pop();
  } else if (next != null && typeof next === 'object') {
    gatewayPath.push(segment);
    collectWithMutablePath(next, path, depth + 1, gatewayPath, out, promoteScalars);
    gatewayPath.pop();
  } else if (
    promoteScalars &&
    next != null &&
    typeof value === 'object' &&
    typeof segment === 'string' &&
    !isDangerousObjectKey(segment)
  ) {
    const promoted: Record<string, any> = {};
    value[segment] = promoted;
    gatewayPath.push(segment);
    collectWithMutablePath(promoted, path, depth + 1, gatewayPath, out, promoteScalars);
    gatewayPath.pop();
  }
}

function pushListWithMutablePath(
  arr: readonly unknown[],
  path: PathSegment[],
  depth: number,
  gatewayPath: PathSegment[],
  out: Array<{ entity: Record<string, any>; gatewayPath: Array<string | number> }>,
  promoteScalars: boolean,
): void {
  for (let index = 0; index < arr.length; index++) {
    const el = arr[index];
    gatewayPath.push(index);
    if (Array.isArray(el)) {
      pushListWithMutablePath(el, path, depth, gatewayPath, out, promoteScalars);
    } else if (el != null && typeof el === 'object') {
      collectWithMutablePath(el, path, depth, gatewayPath, out, promoteScalars);
    }
    gatewayPath.pop();
  }
}

function collectWithAncestors(
  value: any,
  path: PathSegment[],
  depth: number,
  gatewayPath: PathSegment[],
  ancestors: object[],
  needAncestors: boolean,
  out: Array<{ entity: Record<string, any>; ancestors: object[]; gatewayPath: PathSegment[] }>,
): void {
  if (value == null) {
    return;
  }
  if (depth === path.length) {
    if (typeof value === 'object') {
      out.push({
        entity: value as Record<string, any>,
        ancestors: needAncestors ? ancestors.slice() : NO_ANCESTORS,
        gatewayPath: gatewayPath.slice(),
      });
    }
    return;
  }
  const segment = path[depth]!;
  if (typeof segment === 'number') {
    if (Array.isArray(value)) {
      const el = value[segment];
      if (el != null) {
        let pushedAncestor = false;
        if (needAncestors && typeof value === 'object') {
          ancestors.push(value);
          pushedAncestor = true;
        }
        gatewayPath.push(segment);
        collectWithAncestors(el, path, depth + 1, gatewayPath, ancestors, needAncestors, out);
        gatewayPath.pop();
        if (pushedAncestor) {
          ancestors.pop();
        }
      }
    }
    return;
  }
  const next = segment === '__proto__' ? ownSegment(value, segment) : value[segment];
  if (Array.isArray(next)) {
    let pushedAncestor = false;
    if (needAncestors && typeof value === 'object') {
      ancestors.push(value);
      pushedAncestor = true;
    }
    gatewayPath.push(segment);
    pushListWithAncestors(next, path, depth + 1, gatewayPath, ancestors, needAncestors, out);
    gatewayPath.pop();
    if (pushedAncestor) {
      ancestors.pop();
    }
  } else if (next != null && typeof next === 'object') {
    let pushedAncestor = false;
    if (needAncestors && typeof value === 'object') {
      ancestors.push(value);
      pushedAncestor = true;
    }
    gatewayPath.push(segment);
    collectWithAncestors(next, path, depth + 1, gatewayPath, ancestors, needAncestors, out);
    gatewayPath.pop();
    if (pushedAncestor) {
      ancestors.pop();
    }
  } else if (
    next != null &&
    typeof value === 'object' &&
    typeof segment === 'string' &&
    !isDangerousObjectKey(segment)
  ) {
    // Promote a primitive leaf to an empty object so deeper path segments can
    // attach. Preserve `needAncestors` — do not force ancestor collection.
    const promoted: Record<string, any> = {};
    value[segment] = promoted;
    let pushedAncestor = false;
    if (needAncestors) {
      ancestors.push(value);
      pushedAncestor = true;
    }
    gatewayPath.push(segment);
    collectWithAncestors(promoted, path, depth + 1, gatewayPath, ancestors, needAncestors, out);
    gatewayPath.pop();
    if (pushedAncestor) {
      ancestors.pop();
    }
  }
}

function pushListWithAncestors(
  arr: readonly unknown[],
  path: PathSegment[],
  depth: number,
  gatewayPath: PathSegment[],
  ancestors: object[],
  needAncestors: boolean,
  out: Array<{ entity: Record<string, any>; ancestors: object[]; gatewayPath: PathSegment[] }>,
): void {
  for (let index = 0; index < arr.length; index++) {
    const el = arr[index];
    gatewayPath.push(index);
    if (Array.isArray(el)) {
      pushListWithAncestors(el, path, depth, gatewayPath, ancestors, needAncestors, out);
    } else if (el != null && typeof el === 'object') {
      collectWithAncestors(el, path, depth, gatewayPath, ancestors, needAncestors, out);
    }
    gatewayPath.pop();
  }
}

/**
 * Shallow-clone an entity at `gatewayPath` so distinct context groups do not
 * share a writable object. Copies ExternalObject annotation symbols.
 * Registers the fork under `ctx.entityForks` so later ordinary merges into the
 * source also reach this position.
 *
 * Containers along `gatewayPath` are copy-on-write so a shared nested array
 * (two parents referencing the same list) is not overwritten for every
 * position that uses that array.
 */
export function forkEntityAtGatewayPath(
  root: Record<string, any>,
  gatewayPath: PathSegment[],
  entity: Record<string, any>,
  ctx?: BackboneExecutionContext,
): Record<string, any> {
  const fork: Record<string, any> = { ...entity };
  // PLAN_RESOLVED_KEYS is non-enumerable — spread does not copy it. Without the
  // marker a later dual-write on the fork replaces instead of mergeRootValues.
  copyPlanResolvedFields(entity, fork);
  // STITCH_KEY_VALUES is also non-enumerable; forks must keep merge-key maps.
  copyStitchKeyValues(entity, fork);
  if (Object.prototype.hasOwnProperty.call(entity, OBJECT_SUBSCHEMA_SYMBOL)) {
    fork[OBJECT_SUBSCHEMA_SYMBOL as any] = (entity as any)[OBJECT_SUBSCHEMA_SYMBOL];
  }
  if (Object.prototype.hasOwnProperty.call(entity, FIELD_SUBSCHEMA_MAP_SYMBOL)) {
    fork[FIELD_SUBSCHEMA_MAP_SYMBOL as any] = {
      ...((entity as any)[FIELD_SUBSCHEMA_MAP_SYMBOL] ?? Object.create(null)),
    };
  }
  if (Object.prototype.hasOwnProperty.call(entity, UNPATHED_ERRORS_SYMBOL)) {
    fork[UNPATHED_ERRORS_SYMBOL as any] = [...((entity as any)[UNPATHED_ERRORS_SYMBOL] ?? [])];
  }
  if (ctx) {
    if (!ctx.entityForks) {
      ctx.entityForks = new WeakMap();
    }
    const list = ctx.entityForks.get(entity);
    if (list) {
      list.push(fork);
    } else {
      ctx.entityForks.set(entity, [fork]);
    }
  }
  if (!gatewayPath.length) {
    return fork;
  }
  let cur: any = root;
  for (let i = 0; i < gatewayPath.length - 1; i++) {
    const seg = gatewayPath[i]!;
    const child = cur[seg];
    if (child == null) {
      return fork;
    }
    // Copy-on-write: clone each container so sibling paths that shared this
    // array/object keep their original reference.
    let clone: any;
    if (Array.isArray(child)) {
      clone = child.slice();
    } else if (typeof child === 'object') {
      clone = { ...child };
      // PLAN_RESOLVED_KEYS is non-enumerable — same as the leaf fork above.
      // Without it a later dual-write on this ancestor clone replaces instead
      // of merging (e.g. loses author.id written before the contextual fork).
      copyPlanResolvedFields(child, clone);
      copyStitchKeyValues(child, clone);
      if (Object.prototype.hasOwnProperty.call(child, OBJECT_SUBSCHEMA_SYMBOL)) {
        clone[OBJECT_SUBSCHEMA_SYMBOL as any] = (child as any)[OBJECT_SUBSCHEMA_SYMBOL];
      }
      if (Object.prototype.hasOwnProperty.call(child, FIELD_SUBSCHEMA_MAP_SYMBOL)) {
        clone[FIELD_SUBSCHEMA_MAP_SYMBOL as any] = {
          ...((child as any)[FIELD_SUBSCHEMA_MAP_SYMBOL] ?? Object.create(null)),
        };
      }
      if (Object.prototype.hasOwnProperty.call(child, UNPATHED_ERRORS_SYMBOL)) {
        clone[UNPATHED_ERRORS_SYMBOL as any] = [...((child as any)[UNPATHED_ERRORS_SYMBOL] ?? [])];
      }
      // Register ancestor clones as forks of the pre-COW object. An ordinary
      // Fetch that captured the ancestor before this clone must still reach
      // the live gateway path when it merges (only the leaf entity fork was
      // registered above).
      if (ctx) {
        if (!ctx.entityForks) {
          ctx.entityForks = new WeakMap();
        }
        const ancestorForks = ctx.entityForks.get(child);
        if (ancestorForks) {
          ancestorForks.push(clone);
        } else {
          ctx.entityForks.set(child, [clone]);
        }
      }
    } else {
      return fork;
    }
    cur[seg] = clone;
    cur = clone;
  }
  cur[gatewayPath[gatewayPath.length - 1]!] = fork;
  return fork;
}
