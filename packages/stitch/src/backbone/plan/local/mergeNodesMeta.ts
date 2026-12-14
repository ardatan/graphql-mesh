import type { QueryPlanBuildNode } from '../../types.js';
import { nodeCompletesIdList } from '../optimize/foldHelpers.js';

/**
 * Union `id` / `completesIds` / external `dependsOn` from overlapping local
 * nodes. Continuations that waited on either original id must still resolve
 * after post-flatten coalesce.
 */
export function mergeLocalFieldNodeDependencyMeta<
  T extends { id?: string; completesIds?: string[]; dependsOn?: string[] },
>(
  node: T,
  sources: ReadonlyArray<{ id?: string; completesIds?: string[]; dependsOn?: string[] }>,
): T {
  const completesIds = [...new Set(sources.flatMap(nodeCompletesIdList))];
  const dependsOn = new Set<string>();
  for (const h of sources) {
    for (const d of h.dependsOn ?? []) {
      dependsOn.add(d);
    }
  }
  for (const id of completesIds) {
    dependsOn.delete(id);
  }
  const hadSchedule = sources.some(
    s => !!s.id || !!s.completesIds?.length || !!s.dependsOn?.length,
  );
  return {
    ...node,
    id: node.id ?? completesIds[0],
    completesIds: completesIds.length ? completesIds : node.completesIds,
    dependsOn: hadSchedule ? [...dependsOn] : node.dependsOn,
  };
}

export function nodeHasAssignedDependencyIds(node: QueryPlanBuildNode): boolean {
  return !!(('completesIds' in node && node.completesIds?.length) || ('id' in node && node.id));
}
