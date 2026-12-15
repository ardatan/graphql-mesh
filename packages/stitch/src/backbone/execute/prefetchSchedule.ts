import type { QueryPlanNodes } from '../types.js';

export type PrefetchPlan = {
  /** Node indices that have a prefetch. */
  indices: number[];
  /** Initial in-degree for each node (0 if no prefetch). */
  waits: number[];
  /** When node j completes, which prefetch waits to decrement. */
  release: number[][];
};

const prefetchBySelection = new WeakMap<QueryPlanNodes, PrefetchPlan | null>();

function nodeCompletesIds(node: QueryPlanNodes['nodes'][number]): string[] {
  if (node.completesIds?.length) {
    return node.completesIds;
  }
  return node.id ? [node.id] : [];
}

/**
 * Build (and cache) the prefetch wait/release graph for a syncTopo selection.
 * Shared by classic Kahn and Router-shaped schedules so inventory can HTTP after
 * root producers while nested-path barriers are still outstanding.
 */
export function prefetchPlanFor(execution: QueryPlanNodes): PrefetchPlan | null {
  let cached = prefetchBySelection.get(execution);
  if (cached !== undefined) {
    return cached;
  }
  const n = execution.nodes.length;
  const idOwner = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    for (const id of nodeCompletesIds(execution.nodes[i]!)) {
      idOwner.set(id, i);
    }
  }
  const waits = new Array<number>(n).fill(0);
  const release: number[][] = Array.from({ length: n }, () => []);
  const indices: number[] = [];
  for (let i = 0; i < n; i++) {
    const node = execution.nodes[i]!;
    if (
      node.kind !== 'Fetch' ||
      !node.prefetchDependsOn?.length ||
      !node.prefetchFlattenPaths?.length
    ) {
      continue;
    }
    const preds = new Set<number>();
    for (const dep of node.prefetchDependsOn) {
      const j = idOwner.get(dep);
      if (j == null || j === i) {
        continue;
      }
      preds.add(j);
    }
    if (!preds.size) {
      continue;
    }
    // Prefetch must start strictly earlier than the real node.
    const fullPreds = new Set<number>();
    const dependsOn = node.dependsOn;
    if (dependsOn != null) {
      for (const dep of dependsOn) {
        const j = idOwner.get(dep);
        if (j != null && j !== i) {
          fullPreds.add(j);
        }
      }
    }
    if (preds.size >= fullPreds.size) {
      continue;
    }
    indices.push(i);
    waits[i] = preds.size;
    for (const j of preds) {
      release[j]!.push(i);
    }
  }
  cached = indices.length ? { indices, waits, release } : null;
  prefetchBySelection.set(execution, cached);
  return cached;
}
