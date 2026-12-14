import { UNPATHED_ERRORS_SYMBOL as UNPATHED_ERRORS_SYMBOL_IMPORT } from '@graphql-tools/delegate';
import { handleMaybePromise, isPromise } from '@whatwg-node/promise-helpers';
import type { MaybePromise } from '@whatwg-node/promise-helpers';
import {
  buildPlanSchedule,
  collectExecutableHops,
  freshWaits,
  type ScheduledHop,
} from '../planSchedule.js';
import { evaluateRunIf } from '../runIf.js';
import type {
  BackboneExecutionContext,
  StitchPlanNode,
  StitchPlanProgram,
  StitchPlanSchedule,
} from '../types.js';
import { executeBatchFetchNode } from './batchFetchNode.js';
import { allMaybePromises } from './executors.js';
import { executeFetchNode } from './fetchNode.js';
import { executeIslandNode } from './islandNode.js';
import { mergeRootValues } from './mergeResults.js';

// Capture live ESM bindings once (vitest export-getter tax).
const UNPATHED_ERRORS_SYMBOL = UNPATHED_ERRORS_SYMBOL_IMPORT;

export { allMaybePromises, awaitMaybePromises, getSubschemaExecutor } from './executors.js';

type ExecutableHop = ScheduledHop;

export function rootResponseKey(hop: Extract<StitchPlanNode, { kind: 'Fetch' }>): string | null {
  if (!hop.rootField) {
    return null;
  }
  // Per-parent `@resolveTo` hops look like root Fetches (rootField set) but
  // must not enter runSameKeyRootFetches (that replaces ctx.data with {}).
  if (hop.resolveToWrite) {
    return null;
  }
  return hop.rootField.alias?.value ?? hop.rootField.name.value;
}

export function entityPathKey(hop: Extract<StitchPlanNode, { kind: 'Fetch' }>): string | null {
  if (!hop.entityTypeName) {
    return null;
  }
  return JSON.stringify(hop.flattenPaths ?? null);
}

export function selectedEntityFields(hop: Extract<StitchPlanNode, { kind: 'Fetch' }>): Set<string> {
  return new Set(hop.selectedFieldNames ?? []);
}

export function runOneHop(hop: ExecutableHop, ctx: BackboneExecutionContext): MaybePromise<void> {
  if (!evaluateRunIf(hop.runIf, ctx.variableValues, ctx.variableDefaults)) {
    return;
  }
  if (hop.kind === 'BatchFetch') {
    return executeBatchFetchNode(hop, ctx);
  }
  if (hop.kind === 'Island') {
    return executeIslandNode(hop, ctx);
  }
  return executeFetchNode(hop, ctx);
}

/** Top-level response keys selected under a root Fetch (skip __typename). */
export function rootFetchTopFields(fetch: Extract<StitchPlanNode, { kind: 'Fetch' }>): string[] {
  return [...(fetch.rootTopResponseKeys ?? [])];
}

/**
 * True when a failed sibling's selection still shows as null/missing on the
 * merged object (e.g. downed subgraph left `subgraph2: null`). List roots that
 * another sibling already filled do not count as holes.
 */
export function failedFetchExplainsHole(
  fetch: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  merged: any,
): boolean {
  if (merged == null) {
    return true;
  }
  if (Array.isArray(merged)) {
    return false;
  }
  if (typeof merged !== 'object') {
    return false;
  }
  for (const name of rootFetchTopFields(fetch)) {
    if (merged[name] == null) {
      return true;
    }
  }
  return false;
}

/**
 * Shared-root Parallel: isolate per-subgraph errors then deep-merge (provides /
 * union-intersection - one owner errors while another returns data).
 *
 * Lift sibling errors only when they explain a hole in the merged object (or
 * every sibling failed). Drop speculative-subgraph errors when another owner
 * already filled the selection (@provides / union probes).
 */
export function runSameKeyRootFetches(
  fetches: Array<Extract<StitchPlanNode, { kind: 'Fetch' }>>,
  ctx: BackboneExecutionContext,
): MaybePromise<void> {
  // Grouped shared-root path bypasses executeHop's runIf check; filter here.
  const runnable = fetches.filter(child =>
    evaluateRunIf(child.runIf, ctx.variableValues, ctx.variableDefaults),
  );
  if (!runnable.length) {
    return;
  }
  const responseKey = rootResponseKey(runnable[0]!)!;
  const jobs = runnable.map(child => {
    const childErrors: any[] = [];
    const childCtx: BackboneExecutionContext = {
      ...ctx,
      data: {},
      errors: childErrors,
    };
    return handleMaybePromise(
      () => executeFetchNode(child, childCtx),
      () => ({
        data: childCtx.data[responseKey],
        errors: childErrors,
      }),
    );
  });
  return handleMaybePromise(
    () => allMaybePromises(jobs),
    (parts: Array<{ data: any; errors: any[] }>) => {
      let merged: any;
      for (const part of parts) {
        // Errors-only siblings set `data[responseKey] = null`; skip that null
        // so a successful sibling's object is not replaced by root null.
        if (part.data != null) {
          merged = mergeRootValues(merged, part.data);
        }
      }
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i]!;
        if (!part.errors.length) {
          continue;
        }
        if (merged === undefined || failedFetchExplainsHole(runnable[i]!, merged)) {
          ctx.errors.push(...part.errors);
          // Stamp onto the merged ExternalObject so nested field resolves can
          // rethrow the original subgraph error (not a nullability bubble).
          if (merged != null && typeof merged === 'object') {
            const existing = (merged as any)[UNPATHED_ERRORS_SYMBOL] as any[] | undefined;
            (merged as any)[UNPATHED_ERRORS_SYMBOL] = existing?.length
              ? [...existing, ...part.errors]
              : [...part.errors];
          }
        }
      }
      if (merged !== undefined) {
        ctx.data[responseKey] = merged;
      } else if (parts.some(part => part.errors.length)) {
        // Every sibling failed or returned null - expose null for nullability
        // bubbling in finalizeRootResult.
        ctx.data[responseKey] = null;
      }
    },
  );
}

/**
 * Continuous dataflow dispatch from `dependsOn` / `completesIds`.
 *
 * Uses the flat plan program when the hop set matches (no Condition).
 * Subscription continue reads that program only when the caller passes it,
 * which is the case when the plan root is the subscription. Otherwise the
 * continue hops are collected for this event.
 * Same-key root Fetches that become ready together still share
 * isolated merge; overlapping same-path entity field writes in one ready flush
 * stay serialized so leaf merges cannot clobber each other.
 */
export function executeDataflowPlan(
  root: StitchPlanNode,
  ctx: BackboneExecutionContext,
  program?: StitchPlanProgram,
): MaybePromise<void> {
  const cachedHops = program?.hops;
  const cachedSchedule = program?.schedule;
  const hops: ExecutableHop[] =
    cachedHops != null &&
    cachedSchedule != null &&
    cachedHops.length === cachedSchedule.waits.length
      ? cachedHops
      : [];
  if (hops.length === 0) {
    collectExecutableHops(root, hops, ctx.variableValues ?? {}, ctx.variableDefaults);
  }
  if (!hops.length) {
    return;
  }
  if (!hops.every(h => h.id != null && h.dependsOn != null)) {
    throw new Error('Stitch plan hops missing id/dependsOn; annotateFetchDeps required');
  }

  const n = hops.length;
  const schedule: StitchPlanSchedule =
    cachedSchedule && cachedSchedule.waits.length === n ? cachedSchedule : buildPlanSchedule(hops);
  const waits = freshWaits(schedule);
  const dependents = schedule.dependents;

  const ready: number[] = [];
  for (let i = 0; i < n; i++) {
    if (waits[i] === 0) {
      ready.push(i);
    }
  }

  let remaining = n;
  let inFlight = 0;
  let settled = false;
  let sawAsync = false;
  let failed = false;
  let pumping = false;
  // Sync-only plans (local subgraphs / bench) never allocate a completion
  // promise — that was a fixed per-request tax on the interpretation path.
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

  const release = (index: number) => {
    remaining--;
    for (const d of dependents[index]!) {
      waits[d]!--;
      if (waits[d] === 0) {
        ready.push(d);
      }
    }
  };

  /** Start work; on settle release dependents and pump. Re-entrant safe. */
  const track = (indices: number[], run: () => MaybePromise<void>) => {
    inFlight++;
    const result = handleMaybePromise(
      run,
      () => {
        for (const i of indices) {
          release(i);
        }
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
  };

  const pump = (): void => {
    if (settled || pumping) {
      return;
    }
    pumping = true;
    try {
      // Drain ready repeatedly so sync completions (via track -> release)
      // that push while we are pumping are picked up without recursion.
      for (;;) {
        if (!ready.length) {
          break;
        }
        // Snapshot current ready set as one flush so same-key root merges
        // and overlapping entity writes can be batched / serialized.
        const flush = ready.splice(0, ready.length);

        // After a non-null mutation root failure, skip remaining hops without
        // running them (no further side effects; data will be null anyway).
        if (ctx.abortRemainingHops) {
          for (const index of flush) {
            release(index);
          }
          continue;
        }

        const rootGroups = new Map<
          string,
          Array<{
            index: number;
            hop: Extract<StitchPlanNode, { kind: 'Fetch' }>;
          }>
        >();
        const rest: Array<{ index: number; hop: ExecutableHop }> = [];
        for (const index of flush) {
          const hop = hops[index]!;
          if (hop.kind === 'Fetch') {
            const key = rootResponseKey(hop);
            if (key != null) {
              let list = rootGroups.get(key);
              if (!list) {
                list = [];
                rootGroups.set(key, list);
              }
              list.push({ index, hop });
              continue;
            }
          }
          rest.push({ index, hop });
        }

        for (const group of rootGroups.values()) {
          if (group.length > 1) {
            track(
              group.map(g => g.index),
              () =>
                runSameKeyRootFetches(
                  group.map(g => g.hop),
                  ctx,
                ),
            );
          } else {
            rest.push(group[0]!);
          }
        }

        const entityByPath = new Map<
          string,
          Array<{
            index: number;
            hop: Extract<StitchPlanNode, { kind: 'Fetch' }>;
          }>
        >();
        const nonEntity: Array<{ index: number; hop: ExecutableHop }> = [];
        for (const item of rest) {
          if (item.hop.kind === 'Fetch') {
            const pk = entityPathKey(item.hop);
            if (pk != null) {
              let list = entityByPath.get(pk);
              if (!list) {
                list = [];
                entityByPath.set(pk, list);
              }
              list.push({
                index: item.index,
                hop: item.hop,
              });
              continue;
            }
          }
          nonEntity.push(item);
        }

        for (const group of entityByPath.values()) {
          let overlapping = false;
          if (group.length > 1) {
            const fieldSets = group.map(g => selectedEntityFields(g.hop));
            outer: for (let i = 0; i < fieldSets.length; i++) {
              for (let j = i + 1; j < fieldSets.length; j++) {
                for (const name of fieldSets[i]!) {
                  if (fieldSets[j]!.has(name)) {
                    overlapping = true;
                    break outer;
                  }
                }
              }
            }
          }
          if (overlapping) {
            // Serialize overlapping same-path writers; release as one unit.
            // Use runOneHop so runIf gates apply (same as non-overlapping path).
            track(
              group.map(g => g.index),
              () => {
                let chain: MaybePromise<void>;
                for (const item of group) {
                  chain = handleMaybePromise(
                    () => chain,
                    () => runOneHop(item.hop, ctx),
                  );
                }
                return chain;
              },
            );
          } else {
            for (const item of group) {
              nonEntity.push(item);
            }
          }
        }

        for (const item of nonEntity) {
          track([item.index], () => runOneHop(item.hop, ctx));
        }
      }

      if (remaining > 0 && inFlight === 0 && !ready.length) {
        // Incomplete dependsOn / schedule bug - do not hang.
        fail(
          new Error(
            'Stitch dataflow stalled: hops remain but none are ready (missing dependsOn edge?)',
          ),
        );
      }
    } finally {
      pumping = false;
    }
  };

  pump();
  tryFinish();
  // Sync success: nothing to await. Sync failure: return the rejected promise
  // so callers do not finalize as if the plan succeeded.
  if (settled && !sawAsync) {
    return failed ? allDone : undefined;
  }
  return ensureAllDone();
}
