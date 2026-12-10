import { isPromise } from '@whatwg-node/promise-helpers';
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
 * Run a compiled sync-topo program: linear hop calls in Kahn order, no
 * per-request collect/waits/ready Maps. Mid-run async chains the remainder.
 */
export function executeStitchPlanProgram(
  program: StitchPlanProgram,
  ctx: BackboneExecutionContext,
): MaybePromise<void> {
  if (program.mode !== 'syncTopo') {
    return undefined;
  }
  const runners = runnersFor(program);
  const { topoOrder } = program;
  const n = topoOrder.length;
  for (let step = 0; step < n; step++) {
    if (ctx.abortRemainingHops) {
      return;
    }
    const result = runners[topoOrder[step]!]!(ctx);
    if (isPromise(result)) {
      return continueAsyncTopo(runners, topoOrder, ctx, step + 1, result);
    }
  }
}

function continueAsyncTopo(
  runners: Array<(ctx: BackboneExecutionContext) => MaybePromise<void>>,
  topoOrder: number[],
  ctx: BackboneExecutionContext,
  nextStep: number,
  pending: Promise<void>,
): Promise<void> {
  const n = topoOrder.length;
  let chain: Promise<void> = pending;
  for (let step = nextStep; step < n; step++) {
    const run = runners[topoOrder[step]!]!;
    chain = chain.then(() => {
      if (ctx.abortRemainingHops) {
        return;
      }
      return run(ctx);
    });
  }
  return chain;
}
