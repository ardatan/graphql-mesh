import { Kind, type FieldNode, type SelectionSetNode } from 'graphql';
import {
  OBJECT_SUBSCHEMA_SYMBOL as OBJECT_SUBSCHEMA_SYMBOL_IMPORT,
  UNPATHED_ERRORS_SYMBOL as UNPATHED_ERRORS_SYMBOL_IMPORT,
} from '@graphql-tools/delegate';
import { handleMaybePromise, isPromise } from '@whatwg-node/promise-helpers';
import type { MaybePromise } from '@whatwg-node/promise-helpers';
import { gateFromDirectives } from '../plan/projection/gates.js';
import { freshWaits, type ScheduledNode } from '../planDependencies.js';
import { evaluateRunIf, isNodeNeeded } from '../runIf.js';
import { isMarkedPlannerStitchKeyInject } from '../stitchKeyAlias.js';
import type { BackboneExecutionContext, QueryPlanNode, QueryPlanNodes } from '../types.js';
import { executeBatchFetchNode } from './batchFetchNode.js';
import { nodesReadyToStart, runGroupOrNodes } from './combine/groupRun.js';
import { createEntityReuseStore, registerReuseProducer } from './entityReuse.js';
import { allMaybePromises } from './executors.js';
import { executeFetchNode } from './fetchNode.js';
import { executeIslandNode } from './islandNode.js';
import { fragmentApplies } from './leafKeys.js';
import { mergeRootValues, stampSubschema } from './mergeResults.js';
import { readRuntimeTypename } from './runtimeTypename.js';

// Capture live ESM bindings once (vitest export-getter tax).
const OBJECT_SUBSCHEMA_SYMBOL = OBJECT_SUBSCHEMA_SYMBOL_IMPORT;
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

/** Root fields this Fetch writes itself (not per-parent `@resolveTo` nodes). */
function writtenRootFields(node: Extract<QueryPlanNode, { kind: 'Fetch' }>): readonly FieldNode[] {
  if (!node.rootField || node.resolveToWrite) {
    return [];
  }
  return (node.rootFields?.length ?? 0) > 1 ? node.rootFields! : [node.rootField];
}

function rootResponseKeys(node: Extract<QueryPlanNode, { kind: 'Fetch' }>): string[] {
  return writtenRootFields(node).map(field => field.alias?.value ?? field.name.value);
}

/** Active fields of `selectionSet` for the runtime type of `value`. */
function* activeFields(
  selectionSet: SelectionSetNode,
  value: Record<string, unknown>,
  ctx: BackboneExecutionContext,
): Generator<FieldNode> {
  for (const selection of selectionSet.selections) {
    const gate = gateFromDirectives(selection.directives);
    if (gate === 'omit' || !evaluateRunIf(gate, ctx.variableValues, ctx.variableCoercers)) {
      continue;
    }
    if (selection.kind === Kind.FIELD) {
      yield selection;
      continue;
    }
    const fragment =
      selection.kind === Kind.FRAGMENT_SPREAD ? ctx.fragments[selection.name.value] : selection;
    if (
      fragment != null &&
      fragmentApplies(ctx.schema, readRuntimeTypename(value), fragment.typeCondition?.name.value)
    ) {
      yield* activeFields(fragment.selectionSet, value, ctx);
    }
  }
}

/** True when `value` is null, or lacks a field that `selectionSet` asks for at any depth. */
function selectionHasHole(
  value: any,
  selectionSet: SelectionSetNode | undefined,
  ctx: BackboneExecutionContext,
): boolean {
  if (value == null) {
    return true;
  }
  if (selectionSet == null || typeof value !== 'object') {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some(item => selectionHasHole(item, selectionSet, ctx));
  }
  for (const field of activeFields(selectionSet, value, ctx)) {
    if (field.name.value === '__typename' || isMarkedPlannerStitchKeyInject(field)) {
      continue;
    }
    if (selectionHasHole(value[field.alias?.value ?? field.name.value], field.selectionSet, ctx)) {
      return true;
    }
  }
  return false;
}

/**
 * True when siblings did not repair what failed at `path`. The failed Fetch's own
 * selection decides: a sibling can return the same object or list without the
 * fields that only the failed subgraph owns.
 */
function errorExplainsHole(
  value: any,
  selectionSet: SelectionSetNode | undefined,
  path: ReadonlyArray<string | number>,
  index: number,
  ctx: BackboneExecutionContext,
): boolean {
  if (value == null) {
    return true;
  }
  if (index === path.length) {
    return selectionHasHole(value, selectionSet, ctx);
  }
  const segment = path[index]!;
  if (Array.isArray(value)) {
    // A whole-root failure expanded onto its leaves has no list index.
    return typeof segment === 'string'
      ? value.some(item => errorExplainsHole(item, selectionSet, path, index, ctx))
      : errorExplainsHole(value[segment], selectionSet, path, index + 1, ctx);
  }
  let childSelection: SelectionSetNode | undefined;
  if (selectionSet != null && typeof value === 'object') {
    const matches: FieldNode[] = [];
    for (const field of activeFields(selectionSet, value, ctx)) {
      if ((field.alias?.value ?? field.name.value) === segment) {
        matches.push(field);
      }
    }
    if (!matches.length) {
      // The path names a skipped or renamed field, so only the object can tell.
      return selectionHasHole(value, selectionSet, ctx);
    }
    const selections = matches.flatMap(field => field.selectionSet?.selections ?? []);
    if (selections.length) {
      childSelection = { kind: Kind.SELECTION_SET, selections };
    }
  }
  return errorExplainsHole(value[segment], childSelection, path, index + 1, ctx);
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
  if (
    !evaluateRunIf(node.runIf, ctx.variableValues, ctx.variableCoercers) ||
    !isNodeNeeded(node, ctx)
  ) {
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

type IsolatedRootPart = {
  fetch: Extract<QueryPlanNode, { kind: 'Fetch' }>;
  data: Record<string, any>;
  errors: any[];
};

/**
 * Run each root Fetch on its own `data` / `errors`, so siblings cannot overwrite
 * each other before the merge. Everything else a Fetch leaves for later nodes
 * must reach `ctx`: a store created lazily on the copy would be lost.
 */
function runIsolatedRootFetches(
  fetches: Array<Extract<QueryPlanNode, { kind: 'Fetch' }>>,
  ctx: BackboneExecutionContext,
): MaybePromise<IsolatedRootPart[]> {
  if (!ctx.leanSkipHashRemember) {
    ctx.entityByRepHash ??= createEntityReuseStore();
  }
  const jobs = fetches.map(fetch => {
    const childCtx: BackboneExecutionContext = {
      ...ctx,
      data: {},
      errors: [],
      reuseProducersById: undefined,
    };
    return handleMaybePromise(
      () => executeFetchNode(fetch, childCtx),
      (): IsolatedRootPart => {
        // The merge may drop this Fetch's errors as repaired. Its own objects still
        // hold the failed nulls, so a later node must not copy from them.
        if (!childCtx.errors.length && childCtx.reuseProducersById != null) {
          for (const [nodeId, objects] of childCtx.reuseProducersById) {
            registerReuseProducer(ctx, nodeId, objects);
          }
        }
        return { fetch, data: childCtx.data, errors: childCtx.errors };
      },
    );
  });
  return allMaybePromises(jobs);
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
  return handleMaybePromise(
    () => runIsolatedRootFetches(runnable, ctx),
    results => {
      const parts = results.map(({ data, errors }) => ({ data: data[responseKey], errors }));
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
 * Isolated merge for root Fetches that share a response key with a multi-root
 * Fetch. Same hole recovery as {@link runSameKeyRootFetches}, applied per key.
 */
function runOverlappingRootFetches(
  fetches: Array<Extract<QueryPlanNode, { kind: 'Fetch' }>>,
  ctx: BackboneExecutionContext,
): MaybePromise<void> {
  const runnable = fetches.filter(child =>
    evaluateRunIf(child.runIf, ctx.variableValues, ctx.variableCoercers),
  );
  if (!runnable.length) {
    return;
  }
  return handleMaybePromise(
    () => runIsolatedRootFetches(runnable, ctx),
    parts => {
      for (const part of parts) {
        // Projection reads this stamp to tell subgraph leaves from local values.
        const subschema = (part.data as any)[OBJECT_SUBSCHEMA_SYMBOL];
        if (subschema !== undefined) {
          stampSubschema(ctx.data, subschema, undefined, ctx.wireFinalResult === true);
        }
      }
      const writers = new Map<string, number[]>();
      for (let i = 0; i < runnable.length; i++) {
        for (const key of rootResponseKeys(runnable[i]!)) {
          let list = writers.get(key);
          if (list == null) {
            list = [];
            writers.set(key, list);
          }
          list.push(i);
        }
      }
      for (const [key, indices] of writers) {
        let merged: any;
        for (const index of indices) {
          const value = parts[index]!.data[key];
          if (value != null) {
            merged = mergeRootValues(merged, value);
          }
        }
        if (merged !== undefined) {
          ctx.data[key] = merged;
        } else if (
          indices.some(
            index => Object.hasOwn(parts[index]!.data, key) || parts[index]!.errors.length,
          )
        ) {
          ctx.data[key] = null;
        }
      }
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i]!;
        if (!part.errors.length) {
          continue;
        }
        const kept: any[] = [];
        for (const error of part.errors) {
          const key = error?.path?.[0];
          const indices = typeof key === 'string' ? writers.get(key) : undefined;
          if (indices != null && indices.length > 1) {
            const field = writtenRootFields(part.fetch).find(
              candidate => (candidate.alias?.value ?? candidate.name.value) === key,
            );
            if (errorExplainsHole(ctx.data[key], field?.selectionSet, error.path, 1, ctx)) {
              kept.push(error);
            }
            continue;
          }
          kept.push(error);
        }
        if (!kept.length) {
          continue;
        }
        ctx.errors.push(...kept);
        for (const error of kept) {
          const key = error?.path?.[0];
          if (typeof key !== 'string') {
            continue;
          }
          const merged = ctx.data[key];
          if (merged != null && typeof merged === 'object') {
            const existing = (merged as any)[UNPATHED_ERRORS_SYMBOL] as any[] | undefined;
            (merged as any)[UNPATHED_ERRORS_SYMBOL] = existing?.length
              ? [...existing, error]
              : [error];
          }
        }
      }
    },
  );
}

function clusterRootFetches(
  items: Array<{
    index: number;
    node: Extract<QueryPlanNode, { kind: 'Fetch' }>;
  }>,
): Array<
  Array<{
    index: number;
    node: Extract<QueryPlanNode, { kind: 'Fetch' }>;
  }>
> {
  const parent = items.map((_, i) => i);
  const find = (i: number): number => {
    let root = i;
    while (parent[root] !== root) {
      root = parent[root]!;
    }
    let cursor = i;
    while (parent[cursor] !== root) {
      const next = parent[cursor]!;
      parent[cursor] = root;
      cursor = next;
    }
    return root;
  };
  const union = (a: number, b: number) => {
    const pa = find(a);
    const pb = find(b);
    if (pa !== pb) {
      parent[pb] = pa;
    }
  };
  const owner = new Map<string, number>();
  for (let i = 0; i < items.length; i++) {
    for (const key of rootResponseKeys(items[i]!.node)) {
      const prev = owner.get(key);
      if (prev == null) {
        owner.set(key, i);
      } else {
        union(prev, i);
      }
    }
  }
  const groups = new Map<number, typeof items>();
  for (let i = 0; i < items.length; i++) {
    const root = find(i);
    let list = groups.get(root);
    if (list == null) {
      list = [];
      groups.set(root, list);
    }
    list.push(items[i]!);
  }
  return [...groups.values()];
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
  // Ready fetches of a combine group that are waiting for the other fetches of the group.
  const held: number[] = [];
  const started = new Set<number>();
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
        if (!ready.length && !held.length) {
          break;
        }
        // Snapshot current ready set as one flush so same-key root merges
        // and overlapping entity writes can be batched / serialized.
        const flush = ready.splice(0, ready.length);
        flush.push(...held);
        held.length = 0;
        const starting = new Set(
          nodesReadyToStart(
            execution,
            ctx,
            flush,
            i => flush.includes(i) && !started.has(i),
            i => started.has(i),
          ),
        );
        for (const index of flush) {
          if (!starting.has(index)) {
            held.push(index);
          }
        }
        if (!starting.size) {
          break;
        }
        for (let i = flush.length - 1; i >= 0; i--) {
          if (!starting.has(flush[i]!)) {
            flush.splice(i, 1);
          }
        }
        for (const index of flush) {
          started.add(index);
        }

        // After a non-null mutation root failure, skip remaining nodes without
        // running them (no further side effects; data will be null anyway).
        if (ctx.abortRemainingNodes) {
          for (const index of flush) {
            release(index);
          }
          continue;
        }

        const rootItems: Array<{
          index: number;
          node: Extract<QueryPlanNode, { kind: 'Fetch' }>;
        }> = [];
        const rest: Array<{ index: number; node: ExecutableNode }> = [];
        for (const index of flush) {
          const node = nodes[index]!;
          if (node.kind === 'Fetch' && rootResponseKeys(node).length) {
            rootItems.push({ index, node });
            continue;
          }
          rest.push({ index, node });
        }

        for (const group of clusterRootFetches(rootItems)) {
          if (group.length > 1) {
            const classicSameKey = group.every(
              item =>
                rootResponseKey(item.node) != null &&
                rootResponseKey(item.node) === rootResponseKey(group[0]!.node),
            );
            track(
              group.map(g => g.index),
              () =>
                classicSameKey
                  ? runSameKeyRootFetches(
                      group.map(g => g.node),
                      ctx,
                    )
                  : runOverlappingRootFetches(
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
          const groupedFetch =
            (item.node.kind === 'Fetch' || item.node.kind === 'BatchFetch') &&
            item.node.combineGroup != null;
          if (!groupedFetch && item.node.kind === 'Fetch') {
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

        const singles: Array<{ index: number; node: ExecutableNode }> = [];
        for (const item of nonEntity) {
          const group =
            item.node.kind === 'Fetch' || item.node.kind === 'BatchFetch'
              ? item.node.combineGroup
              : undefined;
          if (group == null) {
            singles.push(item);
          }
        }
        for (const item of singles) {
          track([item.index], () => runOneNode(item.node, ctx));
        }
        const grouped = nonEntity.filter(item => !singles.includes(item)).map(item => item.index);
        if (grouped.length) {
          runGroupOrNodes(
            execution,
            grouped,
            ctx,
            index => runOneNode(nodes[index]!, ctx),
            (index, nodeResult) => {
              track([index], () => nodeResult);
            },
          );
        }
      }

      if (remaining > 0 && inFlight === 0 && !ready.length && !held.length) {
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
