import { handleMaybePromise, isPromise } from '@whatwg-node/promise-helpers';
import type { MaybePromise } from '@whatwg-node/promise-helpers';
import type { BackboneExecutionContext, StitchPlanProgram } from '../types.js';
import { executeBatchFetchNode } from './batchFetchNode.js';
import { executeCompiledBatchFetch, tryCompileBatchFetch } from './compiledBatch.js';
import { runOneHop } from './dataflow.js';
import { executeFetchNode, prefetchEntityFetch } from './fetchNode.js';

const runnersByProgram = new WeakMap<
  StitchPlanProgram,
  Array<(ctx: BackboneExecutionContext) => MaybePromise<void>>
>();

type PrefetchPlan = {
  /** Hop indices that have a prefetch. */
  indices: number[];
  /** Initial in-degree for each hop (0 if no prefetch). */
  waits: number[];
  /** When hop j completes, which prefetch waits to decrement. */
  release: number[][];
};

const prefetchByProgram = new WeakMap<StitchPlanProgram, PrefetchPlan | null>();

function hopCompletesIds(hop: StitchPlanProgram['hops'][number]): string[] {
  if (hop.completesIds?.length) {
    return hop.completesIds;
  }
  return hop.id ? [hop.id] : [];
}

function prefetchPlanFor(program: StitchPlanProgram): PrefetchPlan | null {
  let cached = prefetchByProgram.get(program);
  if (cached !== undefined) {
    return cached;
  }
  const n = program.hops.length;
  const idOwner = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    for (const id of hopCompletesIds(program.hops[i]!)) {
      idOwner.set(id, i);
    }
  }
  const waits = new Array<number>(n).fill(0);
  const release: number[][] = Array.from({ length: n }, () => []);
  const indices: number[] = [];
  for (let i = 0; i < n; i++) {
    const hop = program.hops[i]!;
    if (
      hop.kind !== 'Fetch' ||
      !hop.prefetchDependsOn?.length ||
      !hop.prefetchFlattenPaths?.length
    ) {
      continue;
    }
    const preds = new Set<number>();
    for (const dep of hop.prefetchDependsOn) {
      const j = idOwner.get(dep);
      if (j == null || j === i) {
        continue;
      }
      preds.add(j);
    }
    if (!preds.size) {
      continue;
    }
    // Prefetch must start strictly earlier than the real hop.
    const fullPreds = new Set<number>();
    for (const dep of hop.dependsOn ?? []) {
      const j = idOwner.get(dep);
      if (j != null && j !== i) {
        fullPreds.add(j);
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
  prefetchByProgram.set(program, cached);
  return cached;
}

function runnersFor(program: StitchPlanProgram) {
  let runners = runnersByProgram.get(program);
  if (runners == null) {
    runners = program.hops.map(hop => {
      if (hop.kind === 'BatchFetch') {
        const compiled = hop.runIf == null ? tryCompileBatchFetch(hop) : null;
        if (compiled != null) {
          return (ctx: BackboneExecutionContext) => executeCompiledBatchFetch(compiled, ctx);
        }
        if (hop.runIf == null) {
          return (ctx: BackboneExecutionContext) => executeBatchFetchNode(hop, ctx);
        }
        return (ctx: BackboneExecutionContext) => runOneHop(hop, ctx);
      }
      if (hop.kind === 'Fetch' && hop.runIf == null) {
        return (ctx: BackboneExecutionContext) => executeFetchNode(hop, ctx);
      }
      return (ctx: BackboneExecutionContext) => runOneHop(hop, ctx);
    });
    runnersByProgram.set(program, runners);
  }
  return runners;
}

/**
 * Run a compiled sync-topo program as Kahn ready-waves.
 *
 * Ready hops are always started in the same turn (DataLoader coalesce). Each
 * hop releases its dependents when *it* settles — same as the dataflow pump —
 * so a fast sibling can unblock dependents without waiting on the whole wave.
 * Sync-only plans stay sync (no Promise allocation).
 *
 * Entity hops with prefetchDependsOn may start HTTP after their root producers
 * while the scheduled hop still waits on nested-path barriers.
 */
export function executeStitchPlanProgram(
  program: StitchPlanProgram,
  ctx: BackboneExecutionContext,
): MaybePromise<void> {
  if (program.mode !== 'syncTopo') {
    return undefined;
  }
  const runners = runnersFor(program);
  const waits = program.schedule.waits.slice();
  // 0 = not started, 1 = finished, 2 = in flight
  const done = new Uint8Array(program.hops.length);
  const prefetch = prefetchPlanFor(program);
  const prefetchWaits = prefetch ? prefetch.waits.slice() : null;
  // 0 = idle/skipped, 1 = finished, 2 = in flight
  const prefetchDone = prefetch ? new Uint8Array(program.hops.length) : null;

  let remaining = program.hops.length;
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

  const releaseHop = (index: number) => {
    done[index] = 1;
    remaining--;
    for (const d of program.schedule.dependents[index]!) {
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
        if (ctx.abortRemainingHops) {
          for (let i = 0; i < done.length; i++) {
            if (done[i] === 0) {
              releaseHop(i);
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
            const hop = program.hops[index]!;
            if (hop.kind !== 'Fetch') {
              prefetchDone[index] = 1;
              continue;
            }
            prefetchDone[index] = 2;
            inFlight++;
            const result = handleMaybePromise(
              () => prefetchEntityFetch(hop, ctx),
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
          // Prefer finishing an in-flight prefetch before the real hop so the
          // reuse cache is warm (and we never double-fetch the same entities).
          if (prefetchDone && prefetchDone[i] === 2) {
            continue;
          }
          ready.push(i);
        }
        if (!ready.length) {
          // Still waiting on in-flight prefetch/hops.
          break;
        }
        // Start every ready hop before awaiting so DataLoader batches coalesce.
        for (const index of ready) {
          // Real hop supersedes an idle prefetch for this index.
          if (prefetchDone && prefetchDone[index] === 0) {
            prefetchDone[index] = 1;
          }
          done[index] = 2;
          inFlight++;
          const result = handleMaybePromise(
            () => runners[index]!(ctx),
            () => {
              releaseHop(index);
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
            'Stitch syncTopo stalled: hops remain but none are ready (missing dependsOn edge?)',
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
