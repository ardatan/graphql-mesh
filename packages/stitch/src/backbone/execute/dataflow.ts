import { UNPATHED_ERRORS_SYMBOL as UNPATHED_ERRORS_SYMBOL_IMPORT } from '@graphql-tools/delegate';
import { handleMaybePromise, isPromise } from '@whatwg-node/promise-helpers';
import type { MaybePromise } from '@whatwg-node/promise-helpers';
import { freshWaits, type ScheduledNode } from '../planDependencies.js';
import { evaluateRunIf } from '../runIf.js';
import type { BackboneExecutionContext, QueryPlanNode, QueryPlanNodes } from '../types.js';
import { executeBatchFetchNode } from './batchFetchNode.js';
import { allMaybePromises } from './executors.js';
import { executeFetchNode } from './fetchNode.js';
import { executeIslandNode } from './islandNode.js';
import { mergeRootValues } from './mergeResults.js';

// Capture live ESM bindings once (vitest export-getter tax).
const UNPATHED_ERRORS_SYMBOL = UNPATHED_ERRORS_SYMBOL_IMPORT;

export { allMaybePromises, awaitMaybePromises, getSubschemaExecutor } from './executors.js';

type ExecutableNode = ScheduledNode;

export function rootResponseKey(node: Extract<QueryPlanNode, { kind: 'Fetch' }>): string | null {
  if (!node.rootField) {
    return null;
  }
  // Per-parent `@resolveTo` nodes look like root Fetches (rootField set) but
  // must not enter runSameKeyRootFetches (that replaces ctx.data with {}).
  if (node.resolveToWrite) {
    return null;
  }
  // A multi-root Fetch writes several response keys itself.
  if ((node.rootFields?.length ?? 0) > 1) {
    return null;
  }
  return node.rootField.alias?.value ?? node.rootField.name.value;
}

export function entityPathKey(node: Extract<QueryPlanNode, { kind: 'Fetch' }>): string | null {
  if (!node.entityTypeName) {
    return null;
  }
  if (node.entityPathKey != null) {
    return node.entityPathKey;
  }
  const paths = node.flattenPaths;
  return paths == null ? 'null' : JSON.stringify(paths);
}

const EMPTY_FIELD_SET: ReadonlySet<string> = new Set();

export function selectedEntityFields(
  node: Extract<QueryPlanNode, { kind: 'Fetch' }>,
): ReadonlySet<string> {
  const names = node.selectedFieldNames;
  if (names == null || names.length === 0) {
    return EMPTY_FIELD_SET;
  }
  return new Set(names);
}

/** True when two selected-field name lists share any name (no Set allocate). */
export function selectedFieldsOverlap(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  if (a == null || b == null || a.length === 0 || b.length === 0) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    const name = a[i]!;
    for (let j = 0; j < b.length; j++) {
      if (b[j] === name) {
        return true;
      }
    }
  }
  return false;
}

export function runOneNode(
  node: ExecutableNode,
  ctx: BackboneExecutionContext,
): MaybePromise<void> {
  if (!evaluateRunIf(node.runIf, ctx.variableValues, ctx.variableCoercers)) {
    return;
  }
  if (node.kind === 'BatchFetch') {
    return executeBatchFetchNode(node, ctx);
  }
  if (node.kind === 'Island') {
    return executeIslandNode(node, ctx);
  }
  return executeFetchNode(node, ctx);
}

const EMPTY_ROOT_TOP_KEYS: readonly string[] = Object.freeze([]);

/** Top-level response keys selected under a root Fetch (skip __typename). */
export function rootFetchTopFields(
  fetch: Extract<QueryPlanNode, { kind: 'Fetch' }>,
): readonly string[] {
  return fetch.rootTopResponseKeys ?? EMPTY_ROOT_TOP_KEYS;
}

/**
 * True when a failed sibling's selection still shows as null/missing on the
 * merged object (e.g. downed subgraph left `subgraph2: null`). List roots that
 * another sibling already filled do not count as holes.
 */
export function failedFetchExplainsHole(
  fetch: Extract<QueryPlanNode, { kind: 'Fetch' }>,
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
  fetches: Array<Extract<QueryPlanNode, { kind: 'Fetch' }>>,
  ctx: BackboneExecutionContext,
): MaybePromise<void> {
  // Grouped shared-root path bypasses executeNode's runIf check; filter here.
  const runnable = fetches.filter(child =>
    evaluateRunIf(child.runIf, ctx.variableValues, ctx.variableCoercers),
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
      } else if (parts.some(part => part.data === null || part.errors.length)) {
        // Every sibling failed or returned null - expose null for nullability
        // bubbling in finalizeRootResult. An absent key stays absent.
        ctx.data[responseKey] = null;
      }
    },
  );
}

/**
 * Continuous dataflow dispatch from `dependsOn` / `completesIds`.
 *
 * Uses the flat plan execution when the node set matches (no Condition).
 * Subscription continue reads that execution only when the caller passes it,
 * which is the case when the plan root is the subscription. Otherwise the
 * continue nodes are collected for this event.
 * Same-key root Fetches that become ready together still share
 * isolated merge; overlapping same-path entity field writes in one ready flush
 * stay serialized so leaf merges cannot clobber each other.
 */
export function executeDataflowPlan(
  execution: QueryPlanNodes,
  ctx: BackboneExecutionContext,
): MaybePromise<void> {
  const nodes = execution.nodes;
  if (!nodes.length) {
    return;
  }
  // Root / no-pred nodes leave `dependsOn` undefined (no empty-array alloc).
  // Execution still needs plan ids; waits come from `execution.dependencies`.
  if (!nodes.every(h => h.id != null)) {
    throw new Error('Stitch plan nodes missing id; annotateFetchDeps required');
  }
  if (execution.dependencies.waits.length !== nodes.length) {
    throw new Error('Stitch plan dependencies/waits length mismatch; annotateFetchDeps required');
  }

  const n = nodes.length;
  const dependencies = execution.dependencies;
  const waits = freshWaits(dependencies);
  const dependents = dependencies.dependents;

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

        // After a non-null mutation root failure, skip remaining nodes without
        // running them (no further side effects; data will be null anyway).
        if (ctx.abortRemainingNodes) {
          for (const index of flush) {
            release(index);
          }
          continue;
        }

        const rootGroups = new Map<
          string,
          Array<{
            index: number;
            node: Extract<QueryPlanNode, { kind: 'Fetch' }>;
          }>
        >();
        const rest: Array<{ index: number; node: ExecutableNode }> = [];
        for (const index of flush) {
          const node = nodes[index]!;
          if (node.kind === 'Fetch') {
            const key = rootResponseKey(node);
            if (key != null) {
              let list = rootGroups.get(key);
              if (!list) {
                list = [];
                rootGroups.set(key, list);
              }
              list.push({ index, node });
              continue;
            }
          }
          rest.push({ index, node });
        }

        for (const group of rootGroups.values()) {
          if (group.length > 1) {
            track(
              group.map(g => g.index),
              () =>
                runSameKeyRootFetches(
                  group.map(g => g.node),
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
            node: Extract<QueryPlanNode, { kind: 'Fetch' }>;
          }>
        >();
        const nonEntity: Array<{ index: number; node: ExecutableNode }> = [];
        for (const item of rest) {
          if (item.node.kind === 'Fetch') {
            const pk = entityPathKey(item.node);
            if (pk != null) {
              let list = entityByPath.get(pk);
              if (!list) {
                list = [];
                entityByPath.set(pk, list);
              }
              list.push({
                index: item.index,
                node: item.node,
              });
              continue;
            }
          }
          nonEntity.push(item);
        }

        for (const group of entityByPath.values()) {
          let overlapping = false;
          if (group.length > 1) {
            outer: for (let i = 0; i < group.length; i++) {
              const a = group[i]!.node.selectedFieldNames;
              for (let j = i + 1; j < group.length; j++) {
                if (selectedFieldsOverlap(a, group[j]!.node.selectedFieldNames)) {
                  overlapping = true;
                  break outer;
                }
              }
            }
          }
          if (overlapping) {
            // Serialize overlapping same-path writers; release as one unit.
            // Use runOneNode so runIf gates apply (same as non-overlapping path).
            track(
              group.map(g => g.index),
              () => {
                let chain: MaybePromise<void>;
                for (const item of group) {
                  chain = handleMaybePromise(
                    () => chain,
                    () => runOneNode(item.node, ctx),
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
          track([item.index], () => runOneNode(item.node, ctx));
        }
      }

      if (remaining > 0 && inFlight === 0 && !ready.length) {
        // Incomplete dependsOn / dependencies bug - do not hang.
        fail(
          new Error(
            'Stitch dataflow stalled: nodes remain but none are ready (missing dependsOn edge?)',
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
