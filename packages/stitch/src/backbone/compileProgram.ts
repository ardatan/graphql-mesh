import {
  buildPlanSchedule,
  collectExecutableHops,
  planHasCondition,
  type ScheduledHop,
} from './planSchedule.js';
import type {
  PathSegment,
  StitchExecutePlan,
  StitchPlanHop,
  StitchPlanNode,
  StitchPlanProgram,
  StitchPlanSchedule,
} from './types.js';

const EMPTY_SCHEDULE: StitchPlanSchedule = { waits: [], dependents: [] };

/**
 * Compile a hop tree into a flat program. Every tree gets a program, including
 * an empty hop list. Condition trees compile both branches in
 * {@link compileStitchExecutePlan}; this function collects hops with the given
 * variable values so a taken branch can be compiled on its own.
 * Sync topo mode runs hops in a precomputed order when Island, resolveTo,
 * fromContext, and concurrent same-key root merges are absent. Other hop sets
 * keep the same hops and schedule with mode dataflow.
 */
export function compileStitchPlanProgram(
  root: StitchPlanNode,
  schedule?: StitchPlanSchedule,
  variableValues: Record<string, unknown> = {},
): StitchPlanProgram {
  const hops: ScheduledHop[] = [];
  collectExecutableHops(root, hops, variableValues);
  return programFromHops(hops, schedule);
}

function programFromHops(hops: ScheduledHop[], schedule?: StitchPlanSchedule): StitchPlanProgram {
  const concreteHops = hops.filter(isConcreteResolveToHop);
  if (!hops.length) {
    return {
      hops,
      schedule: EMPTY_SCHEDULE,
      topoOrder: [],
      mode: 'syncTopo',
      concreteHops,
    };
  }

  const resolvedSchedule =
    schedule && schedule.waits.length === hops.length ? schedule : buildPlanSchedule(hops);
  const topoOrder = topologicalOrder(resolvedSchedule) ?? hops.map((_, index) => index);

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
      concreteHops,
    };
  }

  return {
    hops,
    schedule: resolvedSchedule,
    topoOrder,
    mode: 'syncTopo',
    concreteHops,
  };
}

function isConcreteResolveToHop(hop: StitchPlanHop): boolean {
  if (hop.kind === 'Fetch') {
    return hop.resolveToWrite != null;
  }
  if (hop.kind === 'BatchFetch') {
    return hop.resolveToBatch != null;
  }
  return false;
}

function firstConditionName(node: StitchPlanNode): string | undefined {
  if (node.kind === 'Condition') {
    return node.condition;
  }
  if (
    (node.kind === 'Island' ||
      node.kind === 'Fetch' ||
      node.kind === 'BatchFetch' ||
      node.kind === 'Subscription') &&
    node.continue
  ) {
    return firstConditionName(node.continue);
  }
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    for (const child of node.nodes) {
      const found = firstConditionName(child);
      if (found) {
        return found;
      }
    }
  }
  return undefined;
}

function findSubscription(
  node: StitchPlanNode,
): Extract<StitchPlanNode, { kind: 'Subscription' }> | null {
  if (node.kind === 'Subscription') {
    return node;
  }
  if (node.kind === 'Parallel' || node.kind === 'Sequence') {
    for (const child of node.nodes) {
      const found = findSubscription(child);
      if (found) {
        return found;
      }
    }
    return null;
  }
  if (node.kind === 'Condition') {
    return (
      (node.ifClause ? findSubscription(node.ifClause) : null) ??
      (node.elseClause ? findSubscription(node.elseClause) : null)
    );
  }
  return null;
}

function collectContinueFlattenPaths(node: StitchPlanNode, out: PathSegment[][]): void {
  if (node.kind === 'Fetch' || node.kind === 'Island') {
    if (node.flattenPaths?.length) {
      out.push(...node.flattenPaths);
    }
    return;
  }
  if (node.kind === 'BatchFetch') {
    for (const alias of node.aliases) {
      out.push(...alias.flattenPaths);
    }
    return;
  }
  if (node.kind === 'Parallel' || node.kind === 'Sequence') {
    for (const child of node.nodes) {
      collectContinueFlattenPaths(child, out);
    }
    return;
  }
  if (node.kind === 'Condition') {
    if (node.ifClause) {
      collectContinueFlattenPaths(node.ifClause, out);
    }
    if (node.elseClause) {
      collectContinueFlattenPaths(node.elseClause, out);
    }
  }
}

/**
 * Compile the build-time hop tree into the execute plan.
 * The tree is not stored on the result.
 */
export function compileStitchExecutePlan(root: StitchPlanNode): StitchExecutePlan {
  const subscription = findSubscription(root) ?? undefined;
  const continueFlattenPaths: PathSegment[][] = [];
  if (subscription?.continue) {
    collectContinueFlattenPaths(subscription.continue, continueFlattenPaths);
  }
  const continueProgram = subscription?.continue
    ? compileStitchPlanProgram(subscription.continue)
    : subscription
      ? compileStitchPlanProgram({ kind: 'Parallel', nodes: [] })
      : undefined;

  if (planHasCondition(root)) {
    const condition = firstConditionName(root) ?? '';
    const ifPlan = compileStitchPlanProgram(root, undefined, { [condition]: true });
    const elsePlan = compileStitchPlanProgram(root, undefined, { [condition]: false });
    return {
      ...elsePlan,
      subscription,
      continueProgram,
      continueFlattenPaths,
      branches: { condition, ifPlan, elsePlan },
    };
  }

  return {
    ...compileStitchPlanProgram(root),
    subscription,
    continueProgram,
    continueFlattenPaths,
  };
}

/** Empty execute plan for incomplete builds. */
export function emptyStitchExecutePlan(): StitchExecutePlan {
  return {
    ...compileStitchPlanProgram({ kind: 'Parallel', nodes: [] }),
    continueFlattenPaths: [],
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
