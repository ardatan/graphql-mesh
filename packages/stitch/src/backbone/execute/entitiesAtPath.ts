import {
  FIELD_SUBSCHEMA_MAP_SYMBOL,
  OBJECT_SUBSCHEMA_SYMBOL,
  UNPATHED_ERRORS_SYMBOL,
} from '@graphql-tools/delegate';
import { copyPlanResolvedFields } from '../planResolvedFields.js';
import type { BackboneExecutionContext, PathSegment } from '../types.js';

export type ParentWithGatewayPath = {
  parent: Record<string, any>;
  gatewayPath: Array<string | number>;
};

export function collectEntitiesAtPath(data: any, path: PathSegment[]): Array<Record<string, any>> {
  return collectEntitiesWithAncestorsAtPath(data, path, false).map(e => e.entity);
}

/**
 * Like {@link collectEntitiesAtPath} but retains each entity's concrete gateway
 * path (with list indices) for error remapping on batched merges.
 */
export function collectEntitiesAtPathWithPaths(
  data: any,
  path: PathSegment[],
): Array<{ entity: Record<string, any>; gatewayPath: Array<string | number> }> {
  return collectEntitiesWithAncestorsAtPath(data, path, false).map(e => ({
    entity: e.entity,
    gatewayPath: e.gatewayPath,
  }));
}

const NO_ANCESTORS: object[] = [];

export function collectEntitiesWithAncestorsAtPath(
  data: any,
  path: PathSegment[],
  needAncestors = true,
): Array<{ entity: Record<string, any>; ancestors: object[]; gatewayPath: PathSegment[] }> {
  type Frame = { value: any; ancestors: object[]; gatewayPath: PathSegment[] };
  let current: Frame[] = [{ value: data, ancestors: [], gatewayPath: [] }];
  for (const segment of path) {
    const next: Frame[] = [];
    for (const frame of current) {
      const item = frame.value;
      if (item == null) {
        continue;
      }
      if (typeof segment === 'number') {
        if (Array.isArray(item)) {
          const el = item[segment];
          if (el != null) {
            next.push({
              value: el,
              ancestors: !needAncestors
                ? NO_ANCESTORS
                : typeof item === 'object'
                  ? [...frame.ancestors, item]
                  : frame.ancestors,
              gatewayPath: [...frame.gatewayPath, segment],
            });
          }
        }
        continue;
      }
      const value = item[segment];
      if (Array.isArray(value)) {
        const ancestors = !needAncestors
          ? NO_ANCESTORS
          : typeof item === 'object'
            ? [...frame.ancestors, item]
            : frame.ancestors;
        const pushList = (arr: readonly unknown[], basePath: PathSegment[]) => {
          for (let index = 0; index < arr.length; index++) {
            const el = arr[index];
            if (Array.isArray(el)) {
              pushList(el, [...basePath, index]);
            } else if (el != null && typeof el === 'object') {
              next.push({
                value: el,
                ancestors,
                gatewayPath: [...basePath, index],
              });
            }
          }
        };
        pushList(value, [...frame.gatewayPath, segment]);
      } else if (value != null && typeof value === 'object') {
        next.push({
          value,
          ancestors: !needAncestors
            ? NO_ANCESTORS
            : typeof item === 'object'
              ? [...frame.ancestors, item]
              : frame.ancestors,
          gatewayPath: [...frame.gatewayPath, segment],
        });
      } else if (value != null && typeof item === 'object') {
        const promoted: Record<string, any> = {};
        item[segment] = promoted;
        next.push({
          value: promoted,
          ancestors: [...frame.ancestors, item],
          gatewayPath: [...frame.gatewayPath, segment],
        });
      }
    }
    current = next;
  }
  return current
    .filter(f => f.value != null && typeof f.value === 'object')
    .map(f => ({
      entity: f.value as Record<string, any>,
      ancestors: f.ancestors,
      gatewayPath: f.gatewayPath,
    }));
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
  if (OBJECT_SUBSCHEMA_SYMBOL in entity) {
    fork[OBJECT_SUBSCHEMA_SYMBOL as any] = (entity as any)[OBJECT_SUBSCHEMA_SYMBOL];
  }
  if (FIELD_SUBSCHEMA_MAP_SYMBOL in entity) {
    fork[FIELD_SUBSCHEMA_MAP_SYMBOL as any] = {
      ...((entity as any)[FIELD_SUBSCHEMA_MAP_SYMBOL] ?? Object.create(null)),
    };
  }
  if (UNPATHED_ERRORS_SYMBOL in entity) {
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
      if (OBJECT_SUBSCHEMA_SYMBOL in child) {
        clone[OBJECT_SUBSCHEMA_SYMBOL as any] = (child as any)[OBJECT_SUBSCHEMA_SYMBOL];
      }
      if (FIELD_SUBSCHEMA_MAP_SYMBOL in child) {
        clone[FIELD_SUBSCHEMA_MAP_SYMBOL as any] = {
          ...((child as any)[FIELD_SUBSCHEMA_MAP_SYMBOL] ?? Object.create(null)),
        };
      }
      if (UNPATHED_ERRORS_SYMBOL in child) {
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
