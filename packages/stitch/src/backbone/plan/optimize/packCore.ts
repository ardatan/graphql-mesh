import type { StitchingInfo } from '@graphql-tools/delegate';
import { orRunIf } from '../../runIf.js';
import type { PathSegment, StitchPlanNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { collectBatchLocs, selectionIsLeafOnly, splitSeqAroundLoc } from './batchShape.js';
import { collectRequiresDeps, fetchDependsOn, tryAbsorbFetches } from './dependsOnCore.js';
import { selectionTouchesPathSuffix } from './dependsOnHelpers.js';
import { applyFetchOrderUpdates, collectEntityFetchOrders } from './dependsOnMore.js';
import {
  entityBatchKey,
  entityTypeKey,
  fetchMergeCompatKey,
  selectionSetKey,
  subschemaObjectId,
} from './fetchKeys.js';
import type { BatchLoc } from './hopTypes.js';
import {
  fetchFlattenPaths,
  flattenSequenceNodes,
  pathIsPrefix,
  pathsEqual,
  pathsHaveNesting,
  toParOrSingle,
  toSeqOrSingle,
} from './paths.js';
import { mergeMultiPathFetches } from './peelMore.js';

/**
 * Hive-style same-path inventory coalesce: walk the whole plan and merge
 * overlapping entity field sets without reordering requires past providers.
 */
export function coalesceSamePathEntityFields(
  root: StitchPlanNode,
  stitchingInfo: StitchingInfo,
  planCtx: PlanCtx,
): StitchPlanNode {
  let current = root;
  for (let iter = 0; iter < 64; iter++) {
    const locs: Array<{
      fetch: Extract<StitchPlanNode, { kind: 'Fetch' }>;
      order: number;
    }> = [];
    collectEntityFetchOrders(current, locs, { n: 0 });
    let absorbed: {
      earlierOrder: number;
      laterOrder: number;
      earlier: Extract<StitchPlanNode, { kind: 'Fetch' }> | null;
      later: Extract<StitchPlanNode, { kind: 'Fetch' }> | null;
    } | null = null;
    outer: for (let i = 0; i < locs.length; i++) {
      for (let j = i + 1; j < locs.length; j++) {
        const a = locs[i]!;
        const b = locs[j]!;
        const intervening = locs.slice(i + 1, j).map(l => l.fetch);
        const result = tryAbsorbFetches(stitchingInfo, a.fetch, b.fetch, intervening, planCtx);
        if (!result) {
          continue;
        }
        absorbed = {
          earlierOrder: a.order,
          laterOrder: b.order,
          earlier: result.earlier,
          later: result.later,
        };
        break outer;
      }
    }
    if (!absorbed) {
      return current;
    }
    const updates = new Map<number, Extract<StitchPlanNode, { kind: 'Fetch' }> | null>();
    updates.set(absorbed.earlierOrder, absorbed.earlier);
    updates.set(absorbed.laterOrder, absorbed.later);
    current = applyFetchOrderUpdates(current, updates, { n: 0 }) ?? current;
  }
  return current;
}

/**
 * Pack consecutive independent entity Fetches into a Parallel wave (Hive
 * products ∥ accounts). Stops before any depends-on edge.
 */
export function packIndependentSequenceFetches(
  nodes: StitchPlanNode[],
  stitchingInfo: StitchingInfo,
  planCtx?: PlanCtx,
): StitchPlanNode[] {
  const out: StitchPlanNode[] = [];
  let i = 0;
  while (i < nodes.length) {
    const n = nodes[i]!;
    if (n.kind !== 'Fetch' || n.rootField || !entityTypeKey(n)) {
      out.push(n);
      i++;
      continue;
    }
    const group: Array<Extract<StitchPlanNode, { kind: 'Fetch' }>> = [n];
    let j = i + 1;
    while (j < nodes.length) {
      const m = nodes[j]!;
      if (m.kind !== 'Fetch' || m.rootField || !entityTypeKey(m)) {
        break;
      }
      const blocked = group.some(g => {
        if (
          fetchDependsOn(stitchingInfo, m, g, undefined, planCtx) ||
          fetchDependsOn(stitchingInfo, g, m, undefined, planCtx)
        ) {
          return true;
        }
        const eitherHasRequires =
          collectRequiresDeps(stitchingInfo, g).length > 0 ||
          collectRequiresDeps(stitchingInfo, m).length > 0;
        for (const gp of fetchFlattenPaths(g)) {
          for (const mp of fetchFlattenPaths(m)) {
            if (pathsEqual(gp, mp)) {
              return true;
            }
            if (!pathIsPrefix(gp, mp) && !pathIsPrefix(mp, gp)) {
              continue;
            }
            // @requires hops stay strictly sequenced vs nested neighbors
            // (requires-circular). Leaf entity hops may share a wave when
            // paths nest (Hive accounts∥products).
            if (eitherHasRequires) {
              return true;
            }
            if (
              pathIsPrefix(gp, mp) &&
              selectionTouchesPathSuffix(g.selectionSet, mp.slice(gp.length))
            ) {
              return true;
            }
            if (
              pathIsPrefix(mp, gp) &&
              selectionTouchesPathSuffix(m.selectionSet, gp.slice(mp.length))
            ) {
              return true;
            }
          }
        }
        return false;
      });
      if (blocked) {
        break;
      }
      group.push(m);
      j++;
    }
    if (group.length > 1) {
      out.push({ kind: 'Parallel', nodes: group });
    } else {
      out.push(group[0]!);
    }
    i = j;
  }
  return out;
}

export function packIndependentWaves(
  node: StitchPlanNode,
  stitchingInfo: StitchingInfo,
  planCtx?: PlanCtx,
): StitchPlanNode {
  if (
    node.kind === 'Island' ||
    node.kind === 'Subscription' ||
    ((node.kind === 'Fetch' || node.kind === 'BatchFetch') && node.continue)
  ) {
    return node.continue
      ? {
          ...node,
          continue: packIndependentWaves(node.continue, stitchingInfo, planCtx),
        }
      : node;
  }
  if (node.kind === 'Condition') {
    return {
      ...node,
      ifClause: node.ifClause
        ? packIndependentWaves(node.ifClause, stitchingInfo, planCtx)
        : undefined,
      elseClause: node.elseClause
        ? packIndependentWaves(node.elseClause, stitchingInfo, planCtx)
        : undefined,
    };
  }
  if (node.kind !== 'Sequence' && node.kind !== 'Parallel') {
    return node;
  }
  const children = node.nodes.map(c => packIndependentWaves(c, stitchingInfo, planCtx));
  if (node.kind === 'Parallel') {
    return children.length === 1 ? children[0]! : { kind: 'Parallel', nodes: children };
  }
  // Keep branch Sequences intact: peeling heads into Sequence barriers
  // stalls independent work (products@users waited on inventory@TP).
  const packed = packIndependentSequenceFetches(children, stitchingInfo, planCtx);
  return liftTrailingInventoryPastParallelJoin(toSeqOrSingle(packed), stitchingInfo, planCtx);
}

/**
 * Trailing inventory inside Parallel(Sequence…) forces the join to wait on
 * I_user even though deep accounts/products don't need it. Lift that hop out
 * and BatchFetch it with the post-join inventory wave when selections match.
 *
 *   Parallel(Seq(A,R,P,I_user), Seq(Pt,…)) ; Parallel(acc,prod) ; I_deep
 * -> Parallel(Seq(A,R,P), Seq(Pt,…)) ; Parallel(acc,prod) ; Batch(I_user,I_deep)
 */
export function liftTrailingInventoryPastParallelJoin(
  node: StitchPlanNode,
  stitchingInfo: StitchingInfo,
  planCtx?: PlanCtx,
): StitchPlanNode {
  if (node.kind !== 'Sequence' || node.nodes.length < 2) {
    return node;
  }
  const [first, ...rest] = node.nodes;
  if (first?.kind !== 'Parallel' || first.nodes.length < 2) {
    return node;
  }

  const lifted: Array<Extract<StitchPlanNode, { kind: 'Fetch' }>> = [];
  const rewrittenBranches: StitchPlanNode[] = [];
  for (const branch of first.nodes) {
    if (branch.kind !== 'Sequence' || branch.nodes.length < 2) {
      rewrittenBranches.push(branch);
      continue;
    }
    const last = branch.nodes[branch.nodes.length - 1]!;
    // Lift trailing leaf entity hops (e.g. inventory {inStock,shippingEstimate})
    // that sibling branches don't need - they only delay the Parallel join.
    if (
      last.kind !== 'Fetch' ||
      !last.entityTypeName ||
      last.rootField ||
      !selectionIsLeafOnly(last.selectionSet)
    ) {
      rewrittenBranches.push(branch);
      continue;
    }
    const siblings = first.nodes.filter(b => b !== branch);
    if (siblings.some(sib => sequenceContainsFetchDependingOn(sib, last, stitchingInfo, planCtx))) {
      rewrittenBranches.push(branch);
      continue;
    }
    lifted.push(last);
    rewrittenBranches.push(toSeqOrSingle(branch.nodes.slice(0, -1)));
  }

  if (!lifted.length) {
    return node;
  }

  const newFirst: StitchPlanNode =
    rewrittenBranches.length === 1
      ? rewrittenBranches[0]!
      : { kind: 'Parallel', nodes: rewrittenBranches };

  // Find a later inventory Fetch with the same selection to BatchFetch into.
  const nextNodes = [...rest];
  let merged = false;
  for (let i = 0; i < nextNodes.length; i++) {
    const cand = nextNodes[i]!;
    if (
      cand.kind === 'Fetch' &&
      lifted.every(
        l =>
          entityTypeKey(l) === entityTypeKey(cand) &&
          selectionSetKey(l.selectionSet) === selectionSetKey(cand.selectionSet) &&
          l.subschema === cand.subschema,
      )
    ) {
      nextNodes[i] = mergeMultiPathFetches([...lifted, cand]);
      merged = true;
      break;
    }
  }
  if (!merged) {
    // Place lifted hops just before the first post-join node that any of them
    // don't depend on - typically Parallel(accounts, products) then inventory.
    // Full compat key (subschema object id, entity, selection, gate) before
    // merge — selection-only grouping would collapse Book+Magazine or same-name
    // subschema clones into one Fetch and drop the other path.
    const byCompat = new Map<string, Array<Extract<StitchPlanNode, { kind: 'Fetch' }>>>();
    for (const l of lifted) {
      const ck =
        fetchMergeCompatKey(l) ??
        `solo:${subschemaObjectId(l.subschema as object)}:${selectionSetKey(l.selectionSet)}`;
      let list = byCompat.get(ck);
      if (!list) {
        list = [];
        byCompat.set(ck, list);
      }
      list.push(l);
    }
    const invNodes = [...byCompat.values()].map(g =>
      g.length === 1 ? g[0]! : mergeMultiPathFetches(g),
    );
    for (const invNode of invNodes) {
      let inserted = false;
      const invKey = fetchMergeCompatKey(invNode);
      for (let i = 0; i < nextNodes.length; i++) {
        const cand = nextNodes[i]!;
        // Same full compat as byCompat grouping / early merge.
        if (
          cand.kind === 'Fetch' &&
          invKey != null &&
          fetchMergeCompatKey(cand) === invKey &&
          invNode.subschema === cand.subschema
        ) {
          nextNodes[i] = mergeMultiPathFetches([invNode, cand]);
          inserted = true;
          break;
        }
      }
      if (!inserted) {
        nextNodes.push(invNode);
      }
    }
  }

  return toSeqOrSingle([newFirst, ...nextNodes]);
}

export function sequenceContainsFetchDependingOn(
  node: StitchPlanNode,
  earlier: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  stitchingInfo: StitchingInfo,
  planCtx?: PlanCtx,
): boolean {
  if (node.kind === 'Fetch') {
    if (fetchDependsOn(stitchingInfo, earlier, node, undefined, planCtx)) {
      return true;
    }
    return node.continue
      ? sequenceContainsFetchDependingOn(node.continue, earlier, stitchingInfo, planCtx)
      : false;
  }
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    return node.nodes.some(c =>
      sequenceContainsFetchDependingOn(c, earlier, stitchingInfo, planCtx),
    );
  }
  if (node.kind === 'Island' && node.continue) {
    return sequenceContainsFetchDependingOn(node.continue, earlier, stitchingInfo, planCtx);
  }
  return false;
}

/**
 * Hive-QP BatchFetch: across Parallel branches that are Sequences, hoist
 * identical entity selections at different flatten paths into one multi-path
 * Fetch between the prefixes and suffixes of those sequences.
 */
export function tryCrossBatchSequences(
  parallelNodes: StitchPlanNode[],
  stitchingInfo?: StitchingInfo,
): StitchPlanNode | null {
  if (parallelNodes.length < 2) {
    return null;
  }
  const seqs = parallelNodes.map(n => flattenSequenceNodes(n));
  const allLocs = collectBatchLocs(seqs);
  const byKey = new Map<string, BatchLoc[]>();
  for (const loc of allLocs) {
    const key = entityBatchKey(loc.fetch);
    if (!key) {
      continue;
    }
    // Keep @requires hops on their home branch (Hive: inventory@topProducts
    // stays in wave 2 beside reviews; do not sink it past the users branch).
    if (stitchingInfo && collectRequiresDeps(stitchingInfo, loc.fetch).length > 0) {
      continue;
    }
    let list = byKey.get(key);
    if (!list) {
      list = [];
      byKey.set(key, list);
    }
    list.push(loc);
  }

  let best: BatchLoc[] | null = null;
  for (const locs of byKey.values()) {
    // Prefer the latest loc per sequence so path prefixes (e.g. PRODUCTS
    // price/weight before shippingEstimate @requires) stay in the prefix.
    const latestBySeq = new Map<number, BatchLoc>();
    for (const loc of locs) {
      const prev = latestBySeq.get(loc.seqIdx);
      if (
        !prev ||
        loc.pos > prev.pos ||
        (loc.pos === prev.pos && (loc.parallelIdx ?? 0) > (prev.parallelIdx ?? 0))
      ) {
        latestBySeq.set(loc.seqIdx, loc);
      }
    }
    const uniq = [...latestBySeq.values()];
    if (uniq.length < 2) {
      continue;
    }
    const paths = uniq.flatMap(l => fetchFlattenPaths(l.fetch));
    let nested = false;
    for (let i = 0; i < paths.length && !nested; i++) {
      for (let j = 0; j < paths.length; j++) {
        if (i !== j && pathIsPrefix(paths[i]!, paths[j]!)) {
          nested = true;
          break;
        }
      }
    }
    if (nested) {
      continue;
    }
    if (!best || uniq.length > best.length) {
      best = uniq;
    }
  }
  if (!best) {
    return null;
  }

  const batchPaths = best.flatMap(l => fetchFlattenPaths(l.fetch));
  const template = best[0]!.fetch;
  // Preserve shared runIf: entityBatchKey groups by gate, so every loc in
  // `best` shares the same gate. Dropping it would dispatch when false.
  let batchRunIf = template.runIf;
  for (let i = 1; i < best.length; i++) {
    batchRunIf = orRunIf(batchRunIf, best[i]!.fetch.runIf);
  }
  const batchFetch: Extract<StitchPlanNode, { kind: 'Fetch' }> = {
    kind: 'Fetch',
    subschema: template.subschema,
    entityTypeName: template.entityTypeName,
    selectionSet: template.selectionSet,
    flattenPaths: batchPaths,
    runIf: batchRunIf,
  };

  const locBySeq = new Map(best.map(l => [l.seqIdx, l]));
  const prefixes: StitchPlanNode[] = [];
  const suffixes: StitchPlanNode[] = [];
  const untouched: StitchPlanNode[] = [];

  for (let si = 0; si < seqs.length; si++) {
    const loc = locBySeq.get(si);
    const seq = seqs[si]!;
    if (!loc) {
      untouched.push(toSeqOrSingle(seq));
      continue;
    }
    const { prefix, suffix } = splitSeqAroundLoc(seq, loc);
    if (prefix.length) {
      prefixes.push(toSeqOrSingle(prefix));
    }
    if (suffix.length) {
      suffixes.push(toSeqOrSingle(suffix));
    }
  }

  const batchChain: StitchPlanNode[] = [];
  if (prefixes.length) {
    batchChain.push(toParOrSingle(prefixes));
  }
  batchChain.push(batchFetch);
  if (suffixes.length) {
    batchChain.push(toParOrSingle(suffixes));
  }
  const batched = toSeqOrSingle(batchChain);
  if (!untouched.length) {
    return batched;
  }
  return { kind: 'Parallel', nodes: [...untouched, batched] };
}

/**
 * Within one Sequence, merge identical entity selections at different paths
 * into one multi-path Fetch. Non-requires batches still land at the latest
 * loc (all prefixes ready). @requires batches refuse to move an early hop
 * past intervening work - that delayed topProducts inventory behind the
 * users branch and widened the Hive gap.
 */
export function tryBatchWithinSequence(
  nodes: StitchPlanNode[],
  stitchingInfo: StitchingInfo,
): StitchPlanNode[] | null {
  const locs = collectBatchLocs([nodes]);
  const byKey = new Map<string, BatchLoc[]>();
  for (const loc of locs) {
    const key = entityBatchKey(loc.fetch);
    if (!key) {
      continue;
    }
    let list = byKey.get(key);
    if (!list) {
      list = [];
      byKey.set(key, list);
    }
    list.push(loc);
  }

  let best: BatchLoc[] | null = null;
  for (const group of byKey.values()) {
    if (group.length < 2) {
      continue;
    }
    const paths = group.flatMap(l => fetchFlattenPaths(l.fetch));
    const pathKeys = new Set(paths.map(p => p.join('\0')));
    if (pathKeys.size < 2) {
      continue;
    }
    if (pathsHaveNesting(paths)) {
      continue;
    }
    const sortedGroup = [...group].sort(
      (a, b) => a.pos - b.pos || (a.parallelIdx ?? 0) - (b.parallelIdx ?? 0),
    );
    const earliest = sortedGroup[0]!;
    const latest = sortedGroup[sortedGroup.length - 1]!;
    if (collectRequiresDeps(stitchingInfo, earliest.fetch).length > 0) {
      // Intervening Sequence slots (e.g. the users∥topProducts Parallel)
      // between early and late inventory - keep waves split like Hive.
      const removePos = new Set(group.map(l => l.pos));
      let intervening = false;
      for (let p = earliest.pos + 1; p < latest.pos; p++) {
        if (!removePos.has(p) && nodes[p]) {
          intervening = true;
          break;
        }
      }
      if (intervening) {
        continue;
      }
    }
    if (!best || group.length > best.length) {
      best = group;
    }
  }
  if (!best) {
    return null;
  }

  // Place batch at the latest loc; remove all group members from the sequence.
  const sorted = [...best].sort(
    (a, b) => a.pos - b.pos || (a.parallelIdx ?? 0) - (b.parallelIdx ?? 0),
  );
  const latest = sorted[sorted.length - 1]!;
  const batchPaths = best.flatMap(l => fetchFlattenPaths(l.fetch));
  const pathMap = new Map<string, PathSegment[]>();
  for (const p of batchPaths) {
    pathMap.set(p.join('\0'), p);
  }
  const dedupedPaths = [...pathMap.values()];
  const template = latest.fetch;
  const batchFetch: Extract<StitchPlanNode, { kind: 'Fetch' }> = {
    kind: 'Fetch',
    subschema: template.subschema,
    entityTypeName: template.entityTypeName,
    selectionSet: template.selectionSet,
    flattenPaths: dedupedPaths,
  };

  // Rebuild sequence: walk positions, skip removed fetches, insert batch at latest.
  const removeSet = new Set(best);
  const out: StitchPlanNode[] = [];
  for (let pos = 0; pos < nodes.length; pos++) {
    const n = nodes[pos]!;
    const locsAtPos = best.filter(l => l.pos === pos);
    if (!locsAtPos.length) {
      out.push(n);
      continue;
    }
    if (n.kind === 'Fetch') {
      // Entire node is a batched fetch - skip; insert batch when we hit latest.
      if (pos === latest.pos && latest.parallelIdx == null) {
        out.push(batchFetch);
      }
      continue;
    }
    if (n.kind === 'Parallel') {
      const removeIdx = new Set(
        locsAtPos.filter(l => l.parallelIdx != null).map(l => l.parallelIdx!),
      );
      const remaining = n.nodes.filter((_, i) => !removeIdx.has(i));
      if (pos === latest.pos) {
        // Insert batch after remaining siblings at this parallel slot.
        if (remaining.length === 1) {
          out.push(remaining[0]!);
        } else if (remaining.length > 1) {
          out.push({ kind: 'Parallel', nodes: remaining });
        }
        out.push(batchFetch);
      } else if (remaining.length === 1) {
        out.push(remaining[0]!);
      } else if (remaining.length > 1) {
        out.push({ kind: 'Parallel', nodes: remaining });
      }
      continue;
    }
    out.push(n);
  }
  void removeSet;
  return out;
}
