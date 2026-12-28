import type { PathSegment, StitchBatchAlias } from '../types.js';
import { readRuntimeTypename } from './runtimeTypename.js';

/** Remap for one parent. Paths and the types along them can need different isolated aliases. */
export function remapsAtGatewayPath(
  node: Pick<StitchBatchAlias, 'dependencyRemaps' | 'dependencyRemapsByScope'>,
  data: Record<string, any>,
  gatewayPath: readonly PathSegment[],
): Record<string, string> | undefined {
  const byScope = node.dependencyRemapsByScope;
  if (!byScope) {
    return node.dependencyRemaps;
  }
  const names: string[] = [];
  const objects: Array<Record<string, any>> = [data];
  let value = data;
  for (const segment of gatewayPath) {
    value = value[segment];
    if (typeof segment === 'string') {
      names.push(segment);
      objects.push(value);
    } else {
      objects[objects.length - 1] = value;
    }
  }
  return byScope.find(
    ({ path, guards }) =>
      path.length === names.length &&
      path.every((segment, i) => segment === names[i]) &&
      guards.every(({ depth, types }) => {
        const typeName = readRuntimeTypename(objects[depth]!);
        return typeName != null && types.has(typeName);
      }),
  )?.remaps;
}
