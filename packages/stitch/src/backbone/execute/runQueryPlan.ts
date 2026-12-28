import { handleMaybePromise, isPromise } from '@whatwg-node/promise-helpers';
import type { MaybePromise } from '@whatwg-node/promise-helpers';
import type { BackboneExecutionContext, QueryPlanNodes } from '../types.js';
import { executeBatchFetchNode } from './batchFetchNode.js';
import { nodesReadyToStart, runGroupOrNodes } from './combine/groupRun.js';
import { executeCompiledBatchFetch, tryCompileBatchFetch } from './compiledBatch.js';
import { runOneNode } from './dataflow.js';
import { executeFetchNode, prefetchEntityFetch } from './fetchNode.js';
import {
  executeLeanScheduleSelection,
  nodeUsesThinRunner,
  planEnablesLeanSchedule,
} from './leanSchedule.js';
import { prefetchPlanFor } from './prefetchSchedule.js';

const runnersBySelection = new WeakMap<
  QueryPlanNodes,
  Array<(ctx: BackboneExecutionContext) => MaybePromise<void>>
>();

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
  // Lean schedule: thin Fetch/BatchFetch when eligible; classic
  // runners for Island / resolveTo / fromContext on the same schedule.
  if (planEnablesLeanSchedule(execution, ctx)) {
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
      // Plain-bag leanWire is fine with prefetch: inventory early HTTP still
      // force-seeds the hash store and the real node tryReuse-skips the second
      // hop. What is not fine is also turning off hash remember (reuseFrom-only)
      // on prefetch plans — that is what caused the Hive GW double inventory.
      ctx.leanWire = true;
      const prefetch = prefetchPlanFor(execution);
      if (prefetch == null) {
        ctx.leanSkipHashRemember = true;
        ctx.entityByRepHash = undefined;
      }
    }
    return executeLeanScheduleSelection(execution, ctx, thinFlags);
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
  // Nodes and prefetches still in flight.
  let startedCount = 0;
  const afterPrefetch = new Map<number, () => void>();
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
    if (done[index] === 1) {
      return;
    }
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
            // A grouped fetch sends its request with the rest of the group, or on its own later.
            if (node.kind !== 'Fetch' || node.combineGroup != null) {
              prefetchDone[index] = 1;
              continue;
            }
            prefetchDone[index] = 2;
            inFlight++;
            // The real node may start while its prefetch is still in flight.
            startedCount++;
            const result = handleMaybePromise(
              () => prefetchEntityFetch(node, ctx),
              () => {
                prefetchDone[index] = 1;
                startedCount--;
                inFlight--;
                afterPrefetch.get(index)?.();
                afterPrefetch.delete(index);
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
          ready.push(i);
        }
        // A fetch of a combine group may keep waiting for the other fetches of its group.
        const starting = nodesReadyToStart(
          execution,
          ctx,
          ready,
          i => done[i] === 0 && waits[i] === 0,
          i => done[i] !== 0,
        );
        for (const index of starting) {
          done[index] = 2;
        }
        if (!starting.length) {
          // Still waiting on in-flight prefetch/nodes.
          break;
        }
        // Start every ready node before awaiting so DataLoader batches coalesce.
        runGroupOrNodes(
          execution,
          starting,
          ctx,
          index => {
            // Prefer finishing an in-flight prefetch before the real node so the reuse cache is
            // warm (and we never double-fetch the same entities).
            if (prefetchDone?.[index] === 2) {
              return new Promise<void>(resolve => afterPrefetch.set(index, resolve)).then(() =>
                runners[index]!(ctx),
              );
            }
            // Real node supersedes an idle prefetch for this index.
            if (prefetchDone && prefetchDone[index] === 0) {
              prefetchDone[index] = 1;
            }
            return runners[index]!(ctx);
          },
          (index, nodeResult) => {
            startedCount++;
            inFlight++;
            const result = handleMaybePromise(
              () => nodeResult,
              () => {
                releaseNode(index);
                startedCount--;
                inFlight--;
                pump();
                tryFinish();
              },
              err => {
                startedCount--;
                inFlight--;
                fail(err);
              },
            );
            if (isPromise(result)) {
              sawAsync = true;
              ensureAllDone();
            }
          },
        );
      }

      if (remaining > 0 && startedCount === 0) {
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
