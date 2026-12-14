import {
  buildPlanSchedule,
  collectExecutableHops,
  planHasCondition,
  type ScheduledHop,
} from './planSchedule.js';
import type { StitchPlanNode, StitchPlanProgram, StitchPlanSchedule } from './types.js';

/**
 * Compile a stitch plan into a flat program when the hop set is fixed.
 * Condition plans stay unset so execute collects the taken branch.
 * Sync topo mode runs hops in a precomputed order when Island, resolveTo,
 * fromContext, and concurrent same-key root merges are absent. Other fixed
 * hop sets keep the same hops and schedule with mode dataflow.
 */
export function compileStitchPlanProgram(
  root: StitchPlanNode,
  schedule?: StitchPlanSchedule,
): StitchPlanProgram | undefined {
  if (planHasCondition(root)) {
    return undefined;
  }
  const hops: ScheduledHop[] = [];
  collectExecutableHops(root, hops, {});
  if (!hops.length) {
    return undefined;
  }
  if (!hops.every(h => h.id != null && h.dependsOn != null)) {
    return undefined;
  }

  const resolvedSchedule =
    schedule && schedule.waits.length === hops.length ? schedule : buildPlanSchedule(hops);
  const topoOrder = topologicalOrder(resolvedSchedule);
  if (topoOrder == null) {
    return undefined;
  }

  let syncTopo = true;
  for (const hop of hops) {
    if (hop.kind === 'Island') {
      syncTopo = false;
      break;
    }
    if (hop.kind === 'Fetch') {
      if (hop.resolveToWrite || hop.contextArguments?.length) {
        syncTopo = false;
        break;
      }
    } else if (hop.kind === 'BatchFetch') {
      if (hop.resolveToBatch) {
        syncTopo = false;
        break;
      }
      for (const alias of hop.aliases) {
        if (alias.contextArguments?.length) {
          syncTopo = false;
          break;
        }
      }
    }
  }

  // Concurrent same-key root Fetches need isolated merge (runSameKeyRootFetches).
  // A linear topo pass would change error/data merge semantics — stay on pump.
  if (!syncTopo || hasConcurrentSameKeyRoots(hops, resolvedSchedule)) {
    return {
      hops,
      schedule: resolvedSchedule,
      topoOrder,
      mode: 'dataflow',
    };
  }

  return {
    hops,
    schedule: resolvedSchedule,
    topoOrder,
    mode: 'syncTopo',
  };
}

/**
 * Kahn topo order matching {@link buildPlanSchedule}'s dependency edges.
 * Returns null on cycle (schedule builder already rejects; belt-and-suspenders).
 */
function topologicalOrder(schedule: StitchPlanSchedule): number[] | null {
  const n = schedule.waits.length;
  const remaining = schedule.waits.slice();
  const queue: number[] = [];
  for (let i = 0; i < n; i++) {
    if (remaining[i] === 0) {
      queue.push(i);
    }
  }
  const order: number[] = [];
  while (queue.length) {
    const i = queue.shift()!;
    order.push(i);
    for (const d of schedule.dependents[i]!) {
      remaining[d]!--;
      if (remaining[d] === 0) {
        queue.push(d);
      }
    }
  }
  return order.length === n ? order : null;
}

function rootResponseKey(hop: Extract<StitchPlanNode, { kind: 'Fetch' }>): string | null {
  if (!hop.rootField) {
    return null;
  }
  if (hop.resolveToWrite) {
    return null;
  }
  return hop.rootField.alias?.value ?? hop.rootField.name.value;
}

function hasConcurrentSameKeyRoots(hops: ScheduledHop[], schedule: StitchPlanSchedule): boolean {
  const byKey = new Map<string, number[]>();
  for (let i = 0; i < hops.length; i++) {
    const hop = hops[i]!;
    if (hop.kind !== 'Fetch') {
      continue;
    }
    const key = rootResponseKey(hop);
    if (key == null) {
      continue;
    }
    let list = byKey.get(key);
    if (!list) {
      list = [];
      byKey.set(key, list);
    }
    list.push(i);
  }
  for (const indices of byKey.values()) {
    if (indices.length < 2) {
      continue;
    }
    for (let a = 0; a < indices.length; a++) {
      for (let b = a + 1; b < indices.length; b++) {
        const i = indices[a]!;
        const j = indices[b]!;
        if (!reaches(schedule, i, j) && !reaches(schedule, j, i)) {
          return true;
        }
      }
    }
  }
  return false;
}

function reaches(schedule: StitchPlanSchedule, from: number, to: number): boolean {
  const seen = new Uint8Array(schedule.waits.length);
  const stack = [from];
  seen[from] = 1;
  while (stack.length) {
    const i = stack.pop()!;
    for (const d of schedule.dependents[i]!) {
      if (d === to) {
        return true;
      }
      if (!seen[d]) {
        seen[d] = 1;
        stack.push(d);
      }
    }
  }
  return false;
}

/** Test helper: concurrent same-key detection. */
export function programNeedsDataflowForSameKeyRoots(
  hops: ScheduledHop[],
  schedule: StitchPlanSchedule,
): boolean {
  return hasConcurrentSameKeyRoots(hops, schedule);
}
