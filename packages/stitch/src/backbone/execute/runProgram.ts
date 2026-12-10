import { handleMaybePromise, isPromise } from '@whatwg-node/promise-helpers';
import type { MaybePromise } from '@whatwg-node/promise-helpers';
import type { BackboneExecutionContext, StitchPlanProgram } from '../types.js';
import { executeBatchFetchNode } from './batchFetchNode.js';
import { executeCompiledBatchFetch, tryCompileBatchFetch } from './compiledBatch.js';
import { runOneHop } from './dataflow.js';
import { executeFetchNode } from './fetchNode.js';

const runnersByProgram = new WeakMap<
  StitchPlanProgram,
  Array<(ctx: BackboneExecutionContext) => MaybePromise<void>>
>();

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
          }
          break;
        }
        const ready: number[] = [];
        for (let i = 0; i < done.length; i++) {
          if (done[i] === 0 && waits[i] === 0) {
            ready.push(i);
          }
        }
        if (!ready.length) {
          break;
        }
        // Start every ready hop before awaiting so DataLoader batches coalesce.
        for (const index of ready) {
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
