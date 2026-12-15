import { handleMaybePromise, isPromise } from '@whatwg-node/promise-helpers';
import type { MaybePromise } from '@whatwg-node/promise-helpers';
import type { BackboneExecutionContext, QueryPlanNodes } from '../types.js';
import { executeBatchFetchNode } from './batchFetchNode.js';
import { executeCompiledBatchFetch, tryCompileBatchFetch } from './compiledBatch.js';
import { runOneNode } from './dataflow.js';
import { executeFetchNode, prefetchEntityFetch } from './fetchNode.js';
import {
  executeRouterShapedSelection,
  nodeUsesThinRunner,
  planEnablesRouterShaped,
} from './routerShaped.js';

const runnersBySelection = new WeakMap<
  QueryPlanNodes,
  Array<(ctx: BackboneExecutionContext) => MaybePromise<void>>
>();

type PrefetchPlan = {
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

function prefetchPlanFor(execution: QueryPlanNodes): PrefetchPlan | null {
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

function runnersFor(execution: QueryPlanNodes) {
  let runners = runnersBySelection.get(execution);
  if (runners == null) {
    runners = execution.nodes.map(node => {
      if (node.kind === 'BatchFetch') {
        const compiled = node.runIf == null ? tryCompileBatchFetch(node) : null;
        if (compiled != null) {
          return (ctx: BackboneExecutionContext) => executeCompiledBatchFetch(compiled, ctx);
        }
        if (node.runIf == null) {
          return (ctx: BackboneExecutionContext) => executeBatchFetchNode(node, ctx);
        }
        return (ctx: BackboneExecutionContext) => runOneNode(node, ctx);
      }
      if (node.kind === 'Fetch' && node.runIf == null) {
        return (ctx: BackboneExecutionContext) => executeFetchNode(node, ctx);
      }
      return (ctx: BackboneExecutionContext) => runOneNode(node, ctx);
    });
    runnersBySelection.set(execution, runners);
  }
  return runners;
}

/**
 * Run a compiled sync-topo execution as Kahn ready-waves.
 *
 * Ready nodes are always started in the same turn (DataLoader coalesce). Each
 * node releases its dependents when *it* settles — same as the dataflow pump —
 * so a fast sibling can unblock dependents without waiting on the whole wave.
 * Sync-only plans stay sync (no Promise allocation).
 *
 * Entity nodes with prefetchDependsOn may start HTTP after their root producers
 * while the scheduled node still waits on nested-path barriers.
 */
export function executeQueryPlanSelection(
  execution: QueryPlanNodes,
  ctx: BackboneExecutionContext,
): MaybePromise<void> {
  if (execution.mode !== 'syncTopo') {
    return undefined;
  }
  // Router-shaped Kahn schedule: thin Fetch/BatchFetch when eligible; classic
  // runners for Island / resolveTo / fromContext on the same schedule.
  if (planEnablesRouterShaped(execution, ctx)) {
    // One thin[] pass shared with the schedule (avoid every()+map double probes).
    const thinFlags = execution.nodes.map(n => nodeUsesThinRunner(n, ctx));
    let allThin = true;
    for (let i = 0; i < thinFlags.length; i++) {
      if (!thinFlags[i]) {
        allThin = false;
        break;
      }
    }
    if (allThin) {
      ctx.leanWire = true;
      ctx.entityByRepHash = undefined;
    }
    return executeRouterShapedSelection(execution, ctx, thinFlags);
  }
  const runners = runnersFor(execution);
  const waits = execution.dependencies.waits.slice();
  // 0 = not started, 1 = finished, 2 = in flight
  const done = new Uint8Array(execution.nodes.length);
  const prefetch = prefetchPlanFor(execution);
  const prefetchWaits = prefetch ? prefetch.waits.slice() : null;
  // 0 = idle/skipped, 1 = finished, 2 = in flight
  const prefetchDone = prefetch ? new Uint8Array(execution.nodes.length) : null;

  let remaining = execution.nodes.length;
  let inFlight = 0;
  let settled = false;
  let sawAsync = false;
  let failed = false;
  let pumping = false;
  let allDone: Promise<void> | undefined;
  let resolveAll: (() => void) | undefined;
  let rejectAll: ((err: unknown) => void) | undefined;

  const ensureAllDone = (): Promise<void> => {
    if (allDone == null) {
      const resolvers = Promise.withResolvers<void>();
      allDone = resolvers.promise;
      resolveAll = resolvers.resolve;
      rejectAll = resolvers.reject;
    }
    return allDone;
  };

  const tryFinish = () => {
    if (settled) {
      return;
    }
    if (remaining === 0 && inFlight === 0) {
      settled = true;
      resolveAll?.();
    }
  };

  const releaseNode = (index: number) => {
    done[index] = 1;
    remaining--;
    for (const d of execution.dependencies.dependents[index]!) {
      waits[d]!--;
    }
    if (prefetchWaits && prefetch) {
      for (const d of prefetch.release[index]!) {
        prefetchWaits[d]!--;
      }
    }
  };

  const fail = (err: unknown) => {
    if (settled) {
      return;
    }
    settled = true;
    failed = true;
    if (rejectAll != null) {
      rejectAll(err);
    } else {
      allDone = Promise.reject(err);
    }
  };

  const pump = (): void => {
    if (settled || pumping) {
      return;
    }
    pumping = true;
    try {
      for (;;) {
        if (ctx.abortRemainingNodes) {
          for (let i = 0; i < done.length; i++) {
            if (done[i] === 0) {
              releaseNode(i);
            }
            if (prefetchDone && prefetchDone[i] === 0) {
              prefetchDone[i] = 1;
            }
          }
          break;
        }

        // Prefetch entity HTTP once root producers settle (overlaps nested barriers).
        if (prefetch && prefetchWaits && prefetchDone) {
          for (const index of prefetch.indices) {
            if (prefetchDone[index] !== 0 || done[index] !== 0) {
              continue;
            }
            if (prefetchWaits[index]! > 0) {
              continue;
            }
            const node = execution.nodes[index]!;
            if (node.kind !== 'Fetch') {
              prefetchDone[index] = 1;
              continue;
            }
            prefetchDone[index] = 2;
            inFlight++;
            const result = handleMaybePromise(
              () => prefetchEntityFetch(node, ctx),
              () => {
                prefetchDone[index] = 1;
                inFlight--;
                pump();
                tryFinish();
              },
              err => {
                inFlight--;
                fail(err);
              },
            );
            if (isPromise(result)) {
              sawAsync = true;
              ensureAllDone();
            }
          }
        }

        const ready: number[] = [];
        for (let i = 0; i < done.length; i++) {
          if (done[i] !== 0 || waits[i] !== 0) {
            continue;
          }
          // Prefer finishing an in-flight prefetch before the real node so the
          // reuse cache is warm (and we never double-fetch the same entities).
          if (prefetchDone && prefetchDone[i] === 2) {
            continue;
          }
          ready.push(i);
        }
        if (!ready.length) {
          // Still waiting on in-flight prefetch/nodes.
          break;
        }
        // Start every ready node before awaiting so DataLoader batches coalesce.
        for (const index of ready) {
          // Real node supersedes an idle prefetch for this index.
          if (prefetchDone && prefetchDone[index] === 0) {
            prefetchDone[index] = 1;
          }
          done[index] = 2;
          inFlight++;
          const result = handleMaybePromise(
            () => runners[index]!(ctx),
            () => {
              releaseNode(index);
              inFlight--;
              pump();
              tryFinish();
            },
            err => {
              inFlight--;
              fail(err);
            },
          );
          if (isPromise(result)) {
            sawAsync = true;
            ensureAllDone();
          }
        }
      }

      if (remaining > 0 && inFlight === 0) {
        fail(
          new Error(
            'Stitch syncTopo stalled: nodes remain but none are ready (missing dependsOn edge?)',
          ),
        );
      }
    } finally {
      pumping = false;
    }
  };

  pump();
  tryFinish();
  if (settled && !sawAsync) {
    return failed ? allDone : undefined;
  }
  return ensureAllDone();
}
