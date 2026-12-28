import {
  FIELD_SUBSCHEMA_MAP_SYMBOL as FIELD_SUBSCHEMA_MAP_SYMBOL_IMPORT,
  UNPATHED_ERRORS_SYMBOL as UNPATHED_ERRORS_SYMBOL_IMPORT,
} from '@graphql-tools/delegate';
import { PLAN_RESOLVED_KEYS as PLAN_RESOLVED_KEYS_IMPORT } from '../planResolvedFields.js';
import { STITCH_KEY_VALUES as STITCH_KEY_VALUES_IMPORT } from '../stitchKeyAlias.js';
import type { PathSegment } from '../types.js';
import { collectEntitiesAtPathWithPaths as collectEntitiesAtPathWithPathsImport } from './entitiesAtPath.js';

const FIELD_SUBSCHEMA_MAP_SYMBOL = FIELD_SUBSCHEMA_MAP_SYMBOL_IMPORT;
const UNPATHED_ERRORS_SYMBOL = UNPATHED_ERRORS_SYMBOL_IMPORT;
const PLAN_RESOLVED_KEYS = PLAN_RESOLVED_KEYS_IMPORT;
const STITCH_KEY_VALUES = STITCH_KEY_VALUES_IMPORT;
const collectEntitiesAtPathWithPaths = collectEntitiesAtPathWithPathsImport;

const { getPrototypeOf, getOwnPropertySymbols, propertyIsEnumerable, defineProperty } = Object;

function copyMap(map: unknown): unknown {
  if (map == null || typeof map !== 'object') {
    return map;
  }
  return getPrototypeOf(map) === null ? Object.assign(Object.create(null), map) : { ...map };
}

function copyAnnotation(symbol: symbol, value: unknown): unknown {
  if (symbol === FIELD_SUBSCHEMA_MAP_SYMBOL || symbol === STITCH_KEY_VALUES) {
    return copyMap(value);
  }
  if (symbol === UNPATHED_ERRORS_SYMBOL) {
    return Array.isArray(value) ? value.slice() : value;
  }
  if (symbol === PLAN_RESOLVED_KEYS) {
    return value instanceof Set ? new Set(value) : value;
  }
  return value;
}

/** Shallow copy of a plain result object that keeps its annotations. */
function copyRecord(source: Record<string, any>, proto: object | null): Record<string, any> {
  const copy: Record<string | symbol, any> =
    proto === null ? Object.assign(Object.create(null), source) : { ...source };
  const symbols = getOwnPropertySymbols(source);
  for (let i = 0; i < symbols.length; i++) {
    const symbol = symbols[i]!;
    const value = copyAnnotation(symbol, (source as Record<symbol, unknown>)[symbol]);
    if (propertyIsEnumerable.call(source, symbol)) {
      copy[symbol] = value;
    } else {
      defineProperty(copy, symbol, { value, writable: true, configurable: true });
    }
  }
  return copy;
}

function copyChildren(copy: Record<string, any>, path: object[]): void {
  for (const key in copy) {
    const child = copy[key];
    if (child !== null && typeof child === 'object') {
      copy[key] = copyValue(child, path);
    }
  }
}

function copyValue(value: any, path: object[]): any {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    let copy: any[] | undefined;
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      if (item === null || typeof item !== 'object') {
        continue;
      }
      const next = copyValue(item, path);
      if (next !== item) {
        copy ??= value.slice();
        copy[i] = next;
      }
    }
    return copy ?? value;
  }
  const proto = getPrototypeOf(value);
  if ((proto !== Object.prototype && proto !== null) || path.includes(value)) {
    return value;
  }
  const copy = copyRecord(value, proto);
  path.push(value);
  copyChildren(copy, path);
  path.pop();
  return copy;
}

/**
 * A copy of a result value whose nested objects and lists belong to the caller alone, so that a
 * later write below one parent does not show up below another. Values without objects are returned
 * as they are.
 */
export function copySharedValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  return copyValue(value, []);
}

/**
 * The entity result to merge into a second parent that has the same key. Only nested objects and
 * lists are copied, because merging copies the top-level fields onto the parent.
 */
export function copySharedEntityResult<T extends Record<string, any>>(entity: T): T {
  let copy: Record<string, any> | undefined;
  for (const key in entity) {
    const child = entity[key];
    if (child === null || typeof child !== 'object') {
      continue;
    }
    const next = copyValue(child, []);
    if (next !== child) {
      if (copy === undefined) {
        const proto = getPrototypeOf(entity);
        if (proto !== Object.prototype && proto !== null) {
          return entity;
        }
        copy = copyRecord(entity, proto);
      }
      copy[key] = next;
    }
  }
  return (copy ?? entity) as T;
}

type SharedResultOwner = {
  flattenPaths?: PathSegment[][];
  sharedResultGroups?: readonly number[];
};

/** The result that each group of parents receives for every key of a batch. */
export type SharedResults = {
  groupOf: Map<Record<string, any>, number> | undefined;
  groupCount: number;
  results: Array<Record<string, any> | undefined>;
};

/**
 * Prepares to copy shared results of `owner`. Returns `undefined` when sharing is safe or every
 * parent has its own key.
 */
export function trackSharedResults(
  owner: SharedResultOwner | undefined,
  data: Record<string, any>,
  parentCount: number,
  keyCount: number,
): SharedResults | undefined {
  const groups = owner?.sharedResultGroups;
  const flattenPaths = owner?.flattenPaths;
  if (groups == null || parentCount <= keyCount || flattenPaths == null) {
    return undefined;
  }
  if (groups.length !== flattenPaths.length) {
    return { groupOf: undefined, groupCount: 1, results: new Array(keyCount) };
  }
  const groupOf = new Map<Record<string, any>, number>();
  const located: Array<{ entity: Record<string, any>; gatewayPath: Array<string | number> }> = [];
  let groupCount = 0;
  for (let i = 0; i < flattenPaths.length; i++) {
    const group = groups[i]!;
    groupCount = Math.max(groupCount, group + 1);
    located.length = 0;
    collectEntitiesAtPathWithPaths(data, flattenPaths[i]!, located, false);
    for (const { entity } of located) {
      if (!groupOf.has(entity)) {
        groupOf.set(entity, group);
      }
    }
  }
  return { groupOf, groupCount, results: new Array(keyCount * groupCount) };
}

/** `entity` for the first group of parents that receives it, and one copy for every other group. */
export function entityResultForParent<T extends Record<string, any>>(
  entity: T,
  shared: SharedResults,
  index: number,
  parent: Record<string, any>,
): T {
  const { groupOf, groupCount, results } = shared;
  const group = groupOf?.get(parent);
  if (group === undefined) {
    if (groupOf === undefined && results[index] === undefined) {
      results[index] = entity;
      return entity;
    }
    return copySharedEntityResult(entity);
  }
  const start = index * groupCount;
  const known = results[start + group];
  if (known !== undefined) {
    return known as T;
  }
  let next: T = entity;
  for (let i = start; i < start + groupCount; i++) {
    if (results[i] !== undefined) {
      next = copySharedEntityResult(entity);
      break;
    }
  }
  results[start + group] = next;
  return next;
}
