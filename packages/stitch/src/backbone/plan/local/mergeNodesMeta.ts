import type { PlanDraftNode } from '../../types.js';
import { mergedDependsOnList, unionCompletesIdList } from '../optimize/foldHelpers.js';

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
  const completesIds = unionCompletesIdList(sources);
  const hadSchedule = sources.some(
    s => !!s.id || !!s.completesIds?.length || !!s.dependsOn?.length,
  );
  const dependsOn = hadSchedule ? mergedDependsOnList(sources, completesIds) : undefined;
  return {
    ...node,
    id: node.id ?? completesIds[0],
    completesIds: completesIds.length ? (completesIds as string[]) : node.completesIds,
    // Empty merged list still replaces prior dependsOn when sources had schedule.
    dependsOn: hadSchedule ? (dependsOn ?? []) : node.dependsOn,
  };
}

export function nodeHasAssignedDependencyIds(node: PlanDraftNode): boolean {
  return !!(('completesIds' in node && node.completesIds?.length) || ('id' in node && node.id));
}
