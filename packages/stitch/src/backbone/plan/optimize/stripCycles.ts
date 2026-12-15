import { collectExecutableNodes } from '../../planDependencies.js';
import type { PathSegment, PlanDraftNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { nodeCompletesIdList, nodeFlattenPaths } from './foldHelpers.js';
import type { ExecutableNode, FoldableEntityNode } from './nodeTypes.js';
import { pathIsPrefix, pathsEqual } from './paths.js';

/**
 * Remove dependsOn edges that make the node graph cyclic, and drop waits on
 * ids no remaining node completes (orphans after elide/fold).
 *
 * Among a cycle, drop edges where an earlier node waits on a later node
 * (annotate order); keep later→earlier so providers still gate consumers.
 * Prefer keeping key path-parent waits (exact parent flatten path, not also
 * at the consumer path) so strip does not strand nested leaves (many-plans f4).
 *
 * Elide/fold can remove a producer while dependents still list its id. Those
 * orphans must be stripped here — otherwise {@link buildQueryPlanDependencies}
 * throws `depends on unknown id` (many-plans after self-recursive reentry).
 */
export function stripDependsOnCycles(root: PlanDraftNode, _planCtx: PlanCtx): PlanDraftNode {
  const nodes: ExecutableNode[] = [];
  collectExecutableNodes(root, nodes, {});
  if (nodes.length < 2) {
    return root;
  }
  const idOwner = new Map<string, number>();
  for (let i = 0; i < nodes.length; i++) {
    for (const id of nodeCompletesIdList(nodes[i]! as FoldableEntityNode)) {
      if (!idOwner.has(id)) {
        idOwner.set(id, i);
      }
    }
    const hid = nodes[i]!.id;
    if (hid && !idOwner.has(hid)) {
      idOwner.set(hid, i);
    }
  }

  // Mutable adjacency: i waits on j.
  const preds: number[][] = nodes.map(() => []);
  for (let i = 0; i < nodes.length; i++) {
    const deps = nodes[i]!.dependsOn;
    if (deps == null || deps.length === 0) {
      continue;
    }
    const seen = new Set<number>();
    for (const d of deps) {
      const j = idOwner.get(d);
      if (j == null || j === i || seen.has(j)) {
        continue;
      }
      seen.add(j);
      preds[i]!.push(j);
    }
  }

  const dropForNode = new Map<number, Set<number>>();
  const markDrop = (from: number, to: number) => {
    let set = dropForNode.get(from);
    if (!set) {
      set = new Set();
      dropForNode.set(from, set);
    }
    set.add(to);
    preds[from] = preds[from]!.filter(j => j !== to);
  };

  const bestPrefixLen = (paths: PathSegment[][], cp: PathSegment[]): number => {
    let best = 0;
    for (const pp of paths) {
      if (pathIsPrefix(pp, cp) && pp.length > best) {
        best = pp.length;
      }
    }
    return best;
  };

  const maxPathLen = (idx: number): number => {
    let m = 0;
    for (const path of nodeFlattenPaths(nodes[idx]!)) {
      if (path.length > m) {
        m = path.length;
      }
    }
    return m;
  };

  /**
   * Pred owns the exact immediate parent flatten path of some consumer path
   * and does not also fetch at that consumer path. Multi-path nodes include
   * shallow ancestors that must not count as key producers for peers —
   * otherwise A↔B both look like immediate parents.
   */
  const isKeyParentEdge = (i: number, j: number): boolean => {
    const consumerPaths = nodeFlattenPaths(nodes[i]!);
    const predPaths = nodeFlattenPaths(nodes[j]!);
    if (!consumerPaths.length || !predPaths.length) {
      return false;
    }
    for (const cp of consumerPaths) {
      if (cp.length < 1) {
        continue;
      }
      const parent = cp.slice(0, -1);
      if (
        predPaths.some(pp => pathsEqual(pp, parent)) &&
        !predPaths.some(pp => pathsEqual(pp, cp))
      ) {
        return true;
      }
    }
    return false;
  };

  /**
   * Keep this wait if `pred` uniquely supplies the deepest remaining path
   * prefix for any consumer flatten path. Shallower ancestors must not count
   * as substitutes — they do not create the child entity key.
   */
  const isLastPathParentEdge = (i: number, j: number): boolean => {
    if (isKeyParentEdge(i, j)) {
      // Peer key parents at the same depth are all needed until only one
      // remains; treat every remaining key parent as protected so step 4
      // cannot strand the sole producer of a nested leaf (many-plans f4).
      return true;
    }
    const consumerPaths = nodeFlattenPaths(nodes[i]!);
    const predPaths = nodeFlattenPaths(nodes[j]!);
    if (!consumerPaths.length || !predPaths.length) {
      return false;
    }
    for (const cp of consumerPaths) {
      const predBest = bestPrefixLen(predPaths, cp);
      if (predBest === 0) {
        continue;
      }
      let other = false;
      for (const k of preds[i]!) {
        if (k === j) {
          continue;
        }
        if (bestPrefixLen(nodeFlattenPaths(nodes[k]!), cp) >= predBest) {
          other = true;
          break;
        }
      }
      if (!other) {
        return true;
      }
    }
    return false;
  };

  const stuckOf = (): number[] => {
    const n = nodes.length;
    const waits = preds.map(p => p.length);
    const dependents: number[][] = Array.from({ length: n }, () => []);
    for (let i = 0; i < n; i++) {
      for (const j of preds[i]!) {
        dependents[j]!.push(i);
      }
    }
    const queue: number[] = [];
    for (let i = 0; i < n; i++) {
      if (waits[i] === 0) {
        queue.push(i);
      }
    }
    let seen = 0;
    const remaining = waits.slice();
    while (queue.length) {
      const i = queue.pop()!;
      seen++;
      for (const d of dependents[i]!) {
        remaining[d]!--;
        if (remaining[d] === 0) {
          queue.push(d);
        }
      }
    }
    if (seen === n) {
      return [];
    }
    const stuck: number[] = [];
    for (let i = 0; i < n; i++) {
      if (remaining[i]! > 0) {
        stuck.push(i);
      }
    }
    return stuck;
  };

  /**
   * Cyclic SCC membership of the wait graph (node → scc id). Downstream nodes
   * that merely wait on a cycle (but are not in one) must keep their waits —
   * fallback edge drops only break real cycles, and only within the same SCC
   * (never cross-component waits between two separate cycles).
   */
  const nodeCyclicScc = (): Map<number, number> => {
    const n = nodes.length;
    const index = new Array<number>(n).fill(-1);
    const lowlink = new Array<number>(n).fill(0);
    const onStack = new Array<boolean>(n).fill(false);
    const stack: number[] = [];
    let idx = 0;
    let sccId = 0;
    const sccOf = new Map<number, number>();
    const strongConnect = (v: number) => {
      index[v] = idx;
      lowlink[v] = idx;
      idx++;
      stack.push(v);
      onStack[v] = true;
      for (const w of preds[v]!) {
        if (index[w] === -1) {
          strongConnect(w);
          lowlink[v] = Math.min(lowlink[v]!, lowlink[w]!);
        } else if (onStack[w]) {
          lowlink[v] = Math.min(lowlink[v]!, index[w]!);
        }
      }
      if (lowlink[v] === index[v]) {
        const component: number[] = [];
        let w: number;
        do {
          w = stack.pop()!;
          onStack[w] = false;
          component.push(w);
        } while (w !== v);
        const cyclic = component.length > 1 || (component.length === 1 && preds[v]!.includes(v));
        if (cyclic) {
          const id = sccId++;
          for (const c of component) {
            sccOf.set(c, id);
          }
        }
      }
    };
    for (let v = 0; v < n; v++) {
      if (index[v] === -1) {
        strongConnect(v);
      }
    }
    return sccOf;
  };

  // Break mutual waits toward deeper consumers / non-key-parent directions
  // before the iterative SCC strip so peer key parents stay intact.
  for (let i = 0; i < nodes.length; i++) {
    for (const j of [...preds[i]!]) {
      if (j <= i || !preds[j]!.includes(i)) {
        continue;
      }
      const iNeedsJ = isKeyParentEdge(i, j);
      const jNeedsI = isKeyParentEdge(j, i);
      if (iNeedsJ && !jNeedsI) {
        markDrop(j, i);
      } else if (jNeedsI && !iNeedsJ) {
        markDrop(i, j);
      } else if (iNeedsJ && jNeedsI) {
        // Both are key-parent edges: do not drop by depth here — a depth tie
        // can remove the sole producer for a consumer flatten path. Leave the
        // mutual waits for the later protected SCC passes, which only break
        // cycles while preserving last path-parent / key edges.
      } else {
        // Neither is a key parent: drop the shallower→deeper wait.
        if (maxPathLen(i) >= maxPathLen(j)) {
          markDrop(j, i);
        } else {
          markDrop(i, j);
        }
      }
    }
  }

  // Iteratively break SCCs. Prefer dropping reuseFrom waits, then one
  // earlier→later edge at a time (never a key / last path-parent),
  // then any non-protected edge, then reverse parent→child, and only then
  // a protected path-parent.
  for (let guard = 0; guard < nodes.length * nodes.length; guard++) {
    const stuck = stuckOf();
    if (!stuck.length) {
      break;
    }
    // Only break waits whose endpoints share the same cyclic SCC — preserve
    // waits from non-cycle nodes and cross-component waits between cycles.
    const sccOf = nodeCyclicScc();
    const stuckCycle = stuck.filter(i => sccOf.has(i));
    if (!stuckCycle.length) {
      break;
    }
    const sameScc = (i: number, j: number): boolean => {
      const a = sccOf.get(i);
      const b = sccOf.get(j);
      return a != null && a === b;
    };
    let removed = false;
    // 1) Drop one reuseFrom edge inside the stuck cycle (annotation-added waits),
    //    unless it is a protected path-parent for a consumer path.
    reuseOuter: for (const i of stuckCycle) {
      const node = nodes[i]!;
      const reuse =
        node.kind === 'Fetch' || node.kind === 'BatchFetch'
          ? new Set(('reuseFrom' in node && node.reuseFrom) || [])
          : new Set<string>();
      if (!reuse.size) {
        continue;
      }
      for (const j of preds[i]!) {
        if (!sameScc(i, j) || isLastPathParentEdge(i, j)) {
          continue;
        }
        const pred = nodes[j]!;
        const predIds = nodeCompletesIdList(pred as FoldableEntityNode);
        const predId = pred.id;
        const isReuse = (predId != null && reuse.has(predId)) || predIds.some(id => reuse.has(id));
        if (isReuse) {
          markDrop(i, j);
          removed = true;
          break reuseOuter;
        }
      }
    }
    if (!removed) {
      // 2) Drop one earlier-waits-on-later edge (i < j), skipping protected parents.
      outer2: for (const i of stuckCycle) {
        for (const j of preds[i]!) {
          if (sameScc(i, j) && i < j && !isLastPathParentEdge(i, j)) {
            markDrop(i, j);
            removed = true;
            break outer2;
          }
        }
      }
    }
    if (!removed) {
      // 3) Drop any one non-protected edge inside the same stuck SCC.
      outer3: for (const i of stuckCycle) {
        for (const j of preds[i]!) {
          if (sameScc(i, j) && !isLastPathParentEdge(i, j)) {
            markDrop(i, j);
            removed = true;
            break outer3;
          }
        }
      }
    }
    if (!removed) {
      // 4) One-way reverse only: waiter is key parent of dep, but dep is NOT a
      //    key parent of the waiter. Mutual A↔B key-parents go to pass 5
      //    (sole-producer checks) — a blind drop strands nested leaves (f4).
      outer4: for (const i of stuckCycle) {
        for (const j of preds[i]!) {
          if (sameScc(i, j) && isKeyParentEdge(j, i) && !isKeyParentEdge(i, j)) {
            markDrop(i, j);
            removed = true;
            break outer4;
          }
        }
      }
    }
    if (!removed) {
      // 5) Prefer non-key-parent, then key-parents with an alternate still present.
      // Do NOT absolute-drop a remaining key-parent — that strands nested leaves (f4).
      const keyParentCount = (i: number, path: PathSegment[]): number => {
        let n = 0;
        for (const j of preds[i]!) {
          const predPaths = nodeFlattenPaths(nodes[j]!);
          const parent = path.slice(0, -1);
          if (
            predPaths.some(pp => pathsEqual(pp, parent)) &&
            !predPaths.some(pp => pathsEqual(pp, path))
          ) {
            n++;
          }
        }
        return n;
      };
      /** Safe to drop i→j when every path that used j as key-parent still has another. */
      const canDropKeyParentEdge = (i: number, j: number): boolean => {
        const consumerPaths = nodeFlattenPaths(nodes[i]!);
        const predPaths = nodeFlattenPaths(nodes[j]!);
        let safeToDrop = true;
        let touched = false;
        for (const cp of consumerPaths) {
          if (cp.length < 1) continue;
          const parent = cp.slice(0, -1);
          const jSuppliesParent = predPaths.some(pp => pathsEqual(pp, parent));
          if (!jSuppliesParent || predPaths.some(pp => pathsEqual(pp, cp))) {
            continue;
          }
          touched = true;
          if (keyParentCount(i, cp) <= 1) {
            safeToDrop = false;
            break;
          }
        }
        return touched && safeToDrop;
      };
      outer5a: for (const i of stuckCycle) {
        for (const j of preds[i]!) {
          if (sameScc(i, j) && !isKeyParentEdge(i, j)) {
            markDrop(i, j);
            removed = true;
            break outer5a;
          }
        }
      }
      /**
       * True when another stuck node has exactly one flatten path that this node
       * also fetches. Dropping key-parents from the multi-path peer lets it
       * race and clobber the single-path leaf (f112 vs f79 at n0.n4.n3 → f4).
       */
      const sharesPathWithSinglePathNode = (i: number): boolean => {
        const paths = nodeFlattenPaths(nodes[i]!);
        if (paths.length < 2) {
          return false;
        }
        for (const s of stuckCycle) {
          if (s === i) {
            continue;
          }
          const sp = nodeFlattenPaths(nodes[s]!);
          if (sp.length !== 1) {
            continue;
          }
          const only = sp[0]!;
          if (paths.some(p => pathsEqual(p, only))) {
            return true;
          }
        }
        return false;
      };
      // Never drop a key-parent wait onto a single-path pred (f79 at
      // n0.n4.n3). Child multi-path nodes (f114 at n0.n4.n3.n2) must keep that
      // gate or they race and strand nested leaves (f4).
      const predIsSinglePath = (j: number): boolean => nodeFlattenPaths(nodes[j]!).length === 1;
      if (!removed) {
        outer5b: for (const i of stuckCycle) {
          if (nodeFlattenPaths(nodes[i]!).length < 2 || sharesPathWithSinglePathNode(i)) {
            continue;
          }
          for (const j of preds[i]!) {
            if (!sameScc(i, j) || !isKeyParentEdge(i, j) || predIsSinglePath(j)) {
              continue;
            }
            // markDrop removes the wait for every flatten path of i — only drop
            // when every path that depended on j still has another producer.
            if (canDropKeyParentEdge(i, j)) {
              markDrop(i, j);
              removed = true;
              break outer5b;
            }
          }
        }
      }
      // 5c) Cycle of key-parents only. Prefer multi-path consumers that do NOT
      // share a flatten path with a single-path leaf gate, and never drop a
      // wait onto a single-path pred (f114→f79).
      if (!removed) {
        const consider = (requireNoSinglePathShare: boolean): boolean => {
          let bestI = -1;
          let bestJ = -1;
          let bestPaths = -1;
          let bestDepth = Infinity;
          for (const i of stuckCycle) {
            const pathCount = nodeFlattenPaths(nodes[i]!).length;
            if (pathCount < 2) {
              continue;
            }
            if (requireNoSinglePathShare && sharesPathWithSinglePathNode(i)) {
              continue;
            }
            for (const j of preds[i]!) {
              if (!sameScc(i, j) || !isKeyParentEdge(i, j) || predIsSinglePath(j)) {
                continue;
              }
              // Same safety as outer5b: every path that used j must keep another producer.
              if (!canDropKeyParentEdge(i, j)) {
                continue;
              }
              const depth = maxPathLen(i);
              const better =
                pathCount > bestPaths ||
                (pathCount === bestPaths &&
                  (depth < bestDepth || (depth === bestDepth && i > bestI)));
              if (better) {
                bestPaths = pathCount;
                bestDepth = depth;
                bestI = i;
                bestJ = j;
              }
            }
          }
          if (bestI >= 0) {
            markDrop(bestI, bestJ);
            return true;
          }
          return false;
        };
        removed = consider(true) || consider(false);
      }
    }
    if (!removed) {
      // 6) Still stuck after sole-producer-safe passes: drop one reverse edge
      // even if mutual key-parent. Leaving the cycle overflows scheduling
      // (many-plans). Prefer reverse parent→child waits so consumer→producer
      // key edges remain whenever a reverse edge exists.
      outer6: for (const i of stuckCycle) {
        for (const j of preds[i]!) {
          if (sameScc(i, j) && isKeyParentEdge(j, i)) {
            markDrop(i, j);
            removed = true;
            break outer6;
          }
        }
      }
    }
    if (!removed) {
      break;
    }
  }

  let hasOrphanDependsOn = false;
  for (const node of nodes) {
    const deps = node.dependsOn;
    if (deps == null || deps.length === 0) {
      continue;
    }
    for (const d of deps) {
      if (!idOwner.has(d)) {
        hasOrphanDependsOn = true;
        break;
      }
    }
    if (hasOrphanDependsOn) {
      break;
    }
  }

  if (!dropForNode.size && !hasOrphanDependsOn) {
    return root;
  }

  const rewrite = (node: PlanDraftNode): PlanDraftNode => {
    if (node.kind === 'Fetch' || node.kind === 'BatchFetch' || node.kind === 'Island') {
      const idx = nodes.indexOf(node as (typeof nodes)[number]);
      const removePreds = idx >= 0 ? dropForNode.get(idx) : undefined;
      let next: PlanDraftNode = node;
      if (node.dependsOn?.length) {
        const filtered = node.dependsOn.filter(d => {
          const j = idOwner.get(d);
          // Drop waits on elided/unknown producers and cycle back-edges.
          if (j == null) {
            return false;
          }
          return removePreds == null || !removePreds.has(j);
        });
        if (filtered.length !== node.dependsOn.length) {
          next = {
            ...node,
            dependsOn: filtered.length ? filtered : undefined,
          };
        }
      }
      if (
        (next.kind === 'Island' || next.kind === 'Fetch' || next.kind === 'BatchFetch') &&
        next.continue
      ) {
        return { ...next, continue: rewrite(next.continue) };
      }
      return next;
    }
    if (node.kind === 'Subscription') {
      return node.continue ? { ...node, continue: rewrite(node.continue) } : node;
    }
    if (node.kind === 'Condition') {
      return {
        ...node,
        ifClause: node.ifClause ? rewrite(node.ifClause) : undefined,
        elseClause: node.elseClause ? rewrite(node.elseClause) : undefined,
      };
    }
    if (node.kind === 'Sequence' || node.kind === 'Parallel') {
      return { kind: node.kind, nodes: node.nodes.map(rewrite) };
    }
    return node;
  };
  return rewrite(root);
}
