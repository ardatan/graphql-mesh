import { getNullableType, isListType, isNonNullType, type GraphQLOutputType } from 'graphql';
import { relocatedError, type ExecutionResult } from '@graphql-tools/utils';
import type { NestedRootOperation } from '../../types.js';
import { defineDataProperty } from '../hydrateEventPayload.js';

export type Data = Record<string, any>;

export interface NestedPosition {
  query: Data;
  path: Array<string | number>;
}

/** Puts the path of the nested `Query` before the path of each error. */
export function prefixErrorPaths(
  errors: ExecutionResult['errors'],
  prefix: ReadonlyArray<string | number>,
) {
  return errors?.map(error => relocatedError(error, [...prefix, ...(error.path ?? [])]));
}

export function takeMarkedPositions(
  data: Data,
  { path, marker }: NestedRootOperation,
): NestedPosition[] {
  const positions: NestedPosition[] = [];
  const currentPath: Array<string | number> = [];
  const visit = (value: unknown, depth: number) => {
    if (value == null || typeof value !== 'object') {
      return;
    }
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index++) {
        currentPath.push(index);
        visit(value[index], depth);
        currentPath.pop();
      }
      return;
    }
    if (depth === path.length) {
      if (Object.hasOwn(value, marker)) {
        positions.push({ query: value, path: [...currentPath] });
      }
      return;
    }
    const segment = path[depth]!;
    if (Object.hasOwn(value, segment)) {
      currentPath.push(segment);
      visit((value as Data)[segment], depth + 1);
      currentPath.pop();
    }
  };
  visit(data, 0);
  for (const { query } of positions) {
    delete query[marker];
  }
  return positions;
}

/** Two operations can select the same field with different subselections. */
function mergeFieldValues(existing: unknown, incoming: unknown): unknown {
  if (existing == null || incoming == null) {
    return existing ?? incoming;
  }
  if (Array.isArray(existing) && Array.isArray(incoming)) {
    return existing.map((item, index) => mergeFieldValues(item, incoming[index]));
  }
  if (!isRecord(existing) || !isRecord(incoming)) {
    return existing;
  }
  const merged: Data = Object.assign(Object.create(Object.getPrototypeOf(existing)), existing);
  for (const [key, value] of Object.entries(incoming)) {
    defineDataProperty(
      merged,
      key,
      Object.hasOwn(merged, key) ? mergeFieldValues(merged[key], value) : value,
    );
  }
  return merged;
}

function isRecord(value: unknown): value is Data {
  if (value == null || typeof value !== 'object') {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function copyValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(copyValue);
  }
  if (!isRecord(value)) {
    return value;
  }
  const copy: Data = Object.create(Object.getPrototypeOf(value));
  for (const [key, child] of Object.entries(value)) {
    defineDataProperty(copy, key, copyValue(child));
  }
  return copy;
}

/** Writes the fields of `nested` into `query` in the order of the client operation. */
export function addNestedFields(
  query: Data,
  nested: Data,
  order: readonly string[],
  copy: boolean,
): void {
  const values = new Map<string, unknown>(Object.entries(query));
  for (const [key, incoming] of Object.entries(nested)) {
    const value = copy ? copyValue(incoming) : incoming;
    values.set(key, values.has(key) ? mergeFieldValues(values.get(key), value) : value);
  }
  for (const key of Object.keys(query)) {
    delete query[key];
  }
  for (const key of order) {
    if (values.has(key)) {
      defineDataProperty(query, key, values.get(key));
      values.delete(key);
    }
  }
  for (const [key, value] of values) {
    defineDataProperty(query, key, value);
  }
}

/** Sets the nearest nullable position at or above `path` to null. Returns false when none is. */
export function nullNearestNullable(
  data: Data,
  path: ReadonlyArray<string | number>,
  types: readonly GraphQLOutputType[],
): boolean {
  let container: any = data;
  let type: GraphQLOutputType | undefined;
  let fieldIndex = 0;
  let nullable: { container: any; key: string | number } | undefined;
  for (const key of path) {
    if (container == null) {
      return true;
    }
    if (typeof key === 'number') {
      const listType = getNullableType(type);
      type = isListType(listType) ? listType.ofType : undefined;
    } else {
      type = types[fieldIndex++];
    }
    if (!isNonNullType(type)) {
      nullable = { container, key };
    }
    container = container[key];
  }
  if (nullable == null) {
    return false;
  }
  nullable.container[nullable.key] = null;
  return true;
}
