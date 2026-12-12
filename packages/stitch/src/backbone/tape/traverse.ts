import type { PathSegment } from '../types.js';
import { K_ARR, K_OBJ, quotedKey, type ResponseTape } from './responseTape.js';

/**
 * Walk `flattenPaths` on the tape (index-free list expansion, same as
 * collectEntitiesAtPath). Calls `visit` with every object node at the path.
 */
export function forEachAtFlattenPaths(
  tape: ResponseTape,
  root: number,
  flattenPaths: PathSegment[][],
  visit: (node: number) => void,
): void {
  for (const path of flattenPaths) {
    walk(tape, root, path, 0, visit);
  }
}

function walk(
  tape: ResponseTape,
  current: number,
  path: PathSegment[],
  depth: number,
  visit: (node: number) => void,
): void {
  if (current === -1 || tape.isNull(current)) {
    return;
  }
  if (depth === path.length) {
    if (tape.kind(current) === K_OBJ) {
      visit(current);
    } else if (tape.kind(current) === K_ARR) {
      tape.forEachItem(current, item => {
        if (tape.kind(item) === K_OBJ) {
          visit(item);
        }
      });
    }
    return;
  }
  const segment = path[depth]!;
  if (typeof segment === 'number') {
    if (tape.kind(current) !== K_ARR) {
      return;
    }
    const item = tape.itemOf(current, segment);
    walk(tape, item, path, depth + 1, visit);
    return;
  }
  if (tape.kind(current) !== K_OBJ) {
    if (tape.kind(current) === K_ARR) {
      tape.forEachItem(current, item => walk(tape, item, path, depth, visit));
    }
    return;
  }
  const next = tape.memberOf(current, quotedKey(segment));
  if (next === -1) {
    return;
  }
  if (tape.kind(next) === K_ARR) {
    tape.forEachItem(next, item => walk(tape, item, path, depth + 1, visit));
  } else {
    walk(tape, next, path, depth + 1, visit);
  }
}

/** True when the tape object has `__typename` equal to `entityTypeName` (or missing). */
export function tapeMatchesEntityType(
  tape: ResponseTape,
  node: number,
  entityTypeName: string,
): boolean {
  const tn = tape.get(node, quotedKey('__typename'));
  if (tn === -1 || tape.isNull(tn)) {
    return true;
  }
  return tape.typename(tn) === entityTypeName;
}
