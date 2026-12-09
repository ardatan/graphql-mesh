import type { StitchPlanNode } from '../../types.js';
import { hopCompletesIdList } from '../optimize/foldHelpers.js';

/**
 * Union `id` / `completesIds` / external `dependsOn` from overlapping local
 * hops. Continuations that waited on either original id must still resolve
 * after post-flatten coalesce.
 */
export function mergeLocalFieldHopScheduleMeta<
  T extends { id?: string; completesIds?: string[]; dependsOn?: string[] },
>(
  hop: T,
  sources: ReadonlyArray<{ id?: string; completesIds?: string[]; dependsOn?: string[] }>,
): T {
  const completesIds = [...new Set(sources.flatMap(hopCompletesIdList))];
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
    ...hop,
    id: hop.id ?? completesIds[0],
    completesIds: completesIds.length ? completesIds : hop.completesIds,
    dependsOn: hadSchedule ? [...dependsOn] : hop.dependsOn,
  };
}

export function hopHasAssignedScheduleIds(node: StitchPlanNode): boolean {
  return !!(('completesIds' in node && node.completesIds?.length) || ('id' in node && node.id));
}
