import { handleMaybePromise, isPromise } from '@whatwg-node/promise-helpers';
import type { MaybePromise } from '@whatwg-node/promise-helpers';
import type { BackboneExecutionContext, StitchPlanProgram } from '../types.js';
import { executeBatchFetchNode } from './batchFetchNode.js';
import { executeCompiledBatchFetch, tryCompileBatchFetch } from './compiledBatch.js';
import { runOneHop } from './dataflow.js';
import { awaitMaybePromises } from './executors.js';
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
 * Sync-only plans stay sync (no Promise allocation). Independent siblings are
 * always started in the same turn so `batch: true` DataLoaders can coalesce
 * across subschema configs that share an executor — matching classic
 * `delegateToSchema` field-resolver parallelism.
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
  const done = new Uint8Array(program.hops.length);
  return pumpReadyWaves(runners, ctx, done, waits, program.schedule.dependents);
}

function releaseHop(
  index: number,
  done: Uint8Array,
  waits: number[],
  dependents: ReadonlyArray<ReadonlyArray<number>>,
): void {
  done[index] = 1;
  for (const d of dependents[index]!) {
    waits[d]!--;
  }
}

function pumpReadyWaves(
  runners: Array<(ctx: BackboneExecutionContext) => MaybePromise<void>>,
  ctx: BackboneExecutionContext,
  done: Uint8Array,
  waits: number[],
  dependents: ReadonlyArray<ReadonlyArray<number>>,
): MaybePromise<void> {
  for (;;) {
    if (ctx.abortRemainingHops) {
      return;
    }

    const ready: number[] = [];
    for (let i = 0; i < done.length; i++) {
      if (done[i] === 0 && waits[i] === 0) {
        ready.push(i);
      }
    }
    if (!ready.length) {
      return;
    }

    // Start every ready hop before awaiting so DataLoader batches coalesce.
    const jobs: Array<MaybePromise<void>> = new Array(ready.length);
    let sawAsync = false;
    for (let k = 0; k < ready.length; k++) {
      const result = runners[ready[k]!]!(ctx);
      jobs[k] = result;
      if (isPromise(result)) {
        sawAsync = true;
      }
    }

    if (!sawAsync) {
      for (const i of ready) {
        releaseHop(i, done, waits, dependents);
      }
      continue;
    }

    return handleMaybePromise(
      () => awaitMaybePromises(jobs),
      () => {
        for (const i of ready) {
          releaseHop(i, done, waits, dependents);
        }
        return pumpReadyWaves(runners, ctx, done, waits, dependents);
      },
    );
  }
}
