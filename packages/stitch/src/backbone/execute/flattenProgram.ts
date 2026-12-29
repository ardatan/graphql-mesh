/**
 * Plan-time / first-use compiled flatten collectors for Mesh execute.
 *
 * Mesh `PathSegment[]` is not Router's FlattenSeg list: string fields auto-expand
 * through arrays (see `collectEntityOnly`), and numeric segments mean a *specific*
 * list index. Closures are compiled once per stable `flattenPaths` reference.
 */
import { isDangerousObjectKey } from '@graphql-tools/utils';
import type { PathSegment } from '../types.js';
import { ownSegment as ownSegmentImport } from './entitiesAtPath.js';

const ownSegment = ownSegmentImport;

export type FlattenCollector = {
  collect(data: any, out: Array<Record<string, any>>): void;
  collectWithPaths(
    data: any,
    out: Array<{ entity: Record<string, any>; gatewayPath: Array<string | number> }>,
  ): void;
};

function compileEntityOnlyWalker(
  path: PathSegment[],
): (value: any, out: Array<Record<string, any>>) => void {
  function walk(value: any, depth: number, out: Array<Record<string, any>>): void {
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
        walk(value[segment], depth + 1, out);
      }
      return;
    }
    const next = segment === '__proto__' ? ownSegment(value, segment) : value[segment];
    if (Array.isArray(next)) {
      pushList(next, depth + 1, out);
    } else if (next != null && typeof next === 'object') {
      walk(next, depth + 1, out);
    } else if (
      // Match classic collectEntityOnly: promote only a non-null scalar in the
      // path. Never write `{}` over null / missing slots.
      next != null &&
      typeof value === 'object' &&
      typeof segment === 'string' &&
      !isDangerousObjectKey(segment)
    ) {
      const promoted: Record<string, any> = {};
      value[segment] = promoted;
      walk(promoted, depth + 1, out);
    }
  }

  function pushList(arr: readonly unknown[], depth: number, out: Array<Record<string, any>>): void {
    for (let i = 0; i < arr.length; i++) {
      const el = arr[i];
      if (Array.isArray(el)) {
        pushList(el, depth, out);
      } else if (el != null && typeof el === 'object') {
        walk(el, depth, out);
      }
    }
  }

  return (value, out) => walk(value, 0, out);
}

function compileWithPathsWalker(path: PathSegment[]) {
  function walk(
    value: any,
    depth: number,
    gatewayPath: PathSegment[],
    out: Array<{ entity: Record<string, any>; gatewayPath: Array<string | number> }>,
  ): void {
    if (value == null) {
      return;
    }
    if (depth === path.length) {
      if (typeof value === 'object') {
        out.push({
          entity: value as Record<string, any>,
          gatewayPath: gatewayPath.slice() as Array<string | number>,
        });
      }
      return;
    }
    const segment = path[depth]!;
    if (typeof segment === 'number') {
      if (Array.isArray(value)) {
        gatewayPath.push(segment);
        walk(value[segment], depth + 1, gatewayPath, out);
        gatewayPath.pop();
      }
      return;
    }
    const next = segment === '__proto__' ? ownSegment(value, segment) : value[segment];
    if (Array.isArray(next)) {
      for (let i = 0; i < next.length; i++) {
        gatewayPath.push(segment, i);
        const el = next[i];
        if (Array.isArray(el)) {
          pushNestedList(el, depth + 1, gatewayPath, out);
        } else if (el != null && typeof el === 'object') {
          walk(el, depth + 1, gatewayPath, out);
        }
        gatewayPath.pop();
        gatewayPath.pop();
      }
    } else if (next != null && typeof next === 'object') {
      gatewayPath.push(segment);
      walk(next, depth + 1, gatewayPath, out);
      gatewayPath.pop();
    } else if (
      // Match classic collectEntityOnly: promote only a non-null scalar in the
      // path. Never write `{}` over null / missing slots.
      next != null &&
      typeof value === 'object' &&
      typeof segment === 'string' &&
      !isDangerousObjectKey(segment)
    ) {
      const promoted: Record<string, any> = {};
      value[segment] = promoted;
      gatewayPath.push(segment);
      walk(promoted, depth + 1, gatewayPath, out);
      gatewayPath.pop();
    }
  }

  function pushNestedList(
    arr: readonly unknown[],
    depth: number,
    gatewayPath: PathSegment[],
    out: Array<{ entity: Record<string, any>; gatewayPath: Array<string | number> }>,
  ): void {
    for (let i = 0; i < arr.length; i++) {
      const el = arr[i];
      if (Array.isArray(el)) {
        pushNestedList(el, depth, gatewayPath, out);
      } else if (el != null && typeof el === 'object') {
        walk(el, depth, gatewayPath, out);
      }
    }
  }

  return (
    value: any,
    gatewayPath: PathSegment[],
    out: Array<{ entity: Record<string, any>; gatewayPath: Array<string | number> }>,
  ) => walk(value, 0, gatewayPath, out);
}

const collectorCache = new WeakMap<object, FlattenCollector>();

/**
 * Compile (or reuse) a multi-path collector. Stable `flattenPaths` array
 * identity from the plan is the cache key (lazy on first hop).
 */
export function compileFlattenCollector(paths: PathSegment[][]): FlattenCollector {
  const cached = collectorCache.get(paths);
  if (cached) {
    return cached;
  }
  const entityWalkers = paths.map(compileEntityOnlyWalker);
  const pathWalkers = paths.map(compileWithPathsWalker);
  const gatewayScratch: PathSegment[] = [];
  const collector: FlattenCollector = {
    collect(data, out) {
      for (const walk of entityWalkers) {
        walk(data, out);
      }
    },
    collectWithPaths(data, out) {
      gatewayScratch.length = 0;
      for (const walk of pathWalkers) {
        walk(data, gatewayScratch, out);
      }
    },
  };
  collectorCache.set(paths, collector);
  return collector;
}
