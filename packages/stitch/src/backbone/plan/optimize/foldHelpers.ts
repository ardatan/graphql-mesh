import type { Subschema } from '@graphql-tools/delegate';
import { collectExecutableNodes } from '../../planDependencies.js';
import type { PathSegment, PlanDraftNode } from '../../types.js';
import type { EntityFetchNode, ExecutableNode, FoldableEntityNode } from './nodeTypes.js';
import { fetchFlattenPaths, islandFlattenPaths } from './paths.js';

export function isEntityFetchNode(n: PlanDraftNode): n is EntityFetchNode {
  return n.kind === 'Fetch' && Boolean(n.entityTypeName) && !n.rootField;
}

export function isFoldableEntityNode(n: PlanDraftNode): n is FoldableEntityNode {
  // `@resolveTo` BatchFetch (resolveToBatch) is not an entity merge node.
  return isEntityFetchNode(n) || (n.kind === 'BatchFetch' && !n.resolveToBatch);
}

/**
 * Subschema identity for BatchFetch grouping. Always object identity — not
 * `name` alone. Federation computed-isolation clones share a graph name
 * (`A`) but only expose their own @requires fields (shippingEstimate vs
 * shippingEstimateEUR); name-keyed BatchFetch filtered the second alias
 * against the first clone and stripped it to bare `upc`.
 */
export function makeSubschemaKeyFn(): (s: Subschema) => string {
  const ids = new WeakMap<object, string>();
  let seq = 0;
  return (s: Subschema): string => {
    let id = ids.get(s);
    if (!id) {
      id = `${s.name ?? 'anon'}:${seq++}`;
      ids.set(s, id);
    }
    return id;
  };
}

export function batchAliasFromEntityNode(
  g: EntityFetchNode,
  index: number,
): Extract<PlanDraftNode, { kind: 'BatchFetch' }>['aliases'][number] {
  const completesIds = nodeCompletesIdList(g);
  return {
    alias: `_e${index}`,
    entityTypeName: g.entityTypeName,
    selectionSet: g.selectionSet,
    flattenPaths: fetchFlattenPaths(g),
    runIf: g.runIf,
    ...(completesIds.length ? { completesIds: completesIds as string[] } : {}),
    ...(g.dependsOn?.length ? { dependsOn: g.dependsOn } : {}),
  };
}

const EMPTY_COMPLETES_IDS: readonly string[] = Object.freeze([]);

/**
 * Completion ids for a node. Returns the existing `completesIds` array when
 * present (callers must not mutate it). No defensive copy.
 */
export function nodeCompletesIdList(node: {
  id?: string;
  completesIds?: readonly string[];
}): readonly string[] {
  if (node.completesIds?.length) {
    return node.completesIds;
  }
  return node.id ? [node.id] : EMPTY_COMPLETES_IDS;
}

/**
 * Unique completion ids across sources. One source reuses
 * {@link nodeCompletesIdList} (no Set). Multiple sources: one pass into a Set
 * and a result array (no flatMap + spread).
 */
export function unionCompletesIdList(
  sources: ReadonlyArray<{ id?: string; completesIds?: readonly string[] }>,
): readonly string[] {
  if (sources.length === 0) {
    return EMPTY_COMPLETES_IDS;
  }
  if (sources.length === 1) {
    return nodeCompletesIdList(sources[0]!);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < sources.length; i++) {
    const ids = nodeCompletesIdList(sources[i]!);
    for (let j = 0; j < ids.length; j++) {
      const id = ids[j]!;
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  return out;
}

/**
 * External dependsOn union minus completion ids. Returns undefined when empty
 * so callers keep the previous `dependsOn`. Materializes the Set once.
 */
export function mergedDependsOnList(
  sources: ReadonlyArray<{ dependsOn?: readonly string[] }>,
  excludeCompletesIds: readonly string[],
): string[] | undefined {
  const dependsOn = new Set<string>();
  for (let i = 0; i < sources.length; i++) {
    const deps = sources[i]!.dependsOn;
    if (!deps?.length) {
      continue;
    }
    for (let j = 0; j < deps.length; j++) {
      dependsOn.add(deps[j]!);
    }
  }
  for (let i = 0; i < excludeCompletesIds.length; i++) {
    dependsOn.delete(excludeCompletesIds[i]!);
  }
  if (!dependsOn.size) {
    return undefined;
  }
  return [...dependsOn];
}

/**
 * Copy union of source nodes' id / completesIds / dependsOn onto a collapsed
 * Fetch (tryUnion / mergeMultiPath / covering coalesce). Without this, same-type
 * coalescing after BatchFetch expansion drops dependencies meta and mixed
 * Parallel(ordinary, contextual) children can lack an `id`.
 */
export function mergeNodeDependencyMeta(
  node: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  sources: ReadonlyArray<{ id?: string; completesIds?: string[]; dependsOn?: string[] }>,
): Extract<PlanDraftNode, { kind: 'Fetch' }> {
  const completesIds = unionCompletesIdList(sources);
  const dependsOn = mergedDependsOnList(sources, completesIds);
  return {
    ...node,
    id: node.id ?? completesIds[0],
    completesIds: completesIds.length ? (completesIds as string[]) : node.completesIds,
    dependsOn: dependsOn ?? node.dependsOn,
  };
}

/** Flatten paths this node writes into (Fetch / Island / BatchFetch aliases). */
export function nodeFlattenPaths(node: ExecutableNode): PathSegment[][] {
  if (node.kind === 'Fetch') {
    return fetchFlattenPaths(node);
  }
  if (node.kind === 'Island') {
    return islandFlattenPaths(node);
  }
  return node.aliases.flatMap(a => (a.flattenPaths?.length ? a.flattenPaths.map(p => [...p]) : []));
}

export function earliestNodeWave(
  node: { dependsOn?: string[] },
  waveById: Map<string, number>,
): number {
  const deps = node.dependsOn;
  if (deps == null || deps.length === 0) {
    return 0;
  }
  let w = 0;
  for (const d of deps) {
    w = Math.max(w, (waveById.get(d) ?? 0) + 1);
  }
  return w;
}

export function buildCompletesWaveMap(root: PlanDraftNode): {
  waves: Map<string, number>;
  cyclic: boolean;
} {
  const nodes: Array<
    | Extract<PlanDraftNode, { kind: 'Fetch' }>
    | Extract<PlanDraftNode, { kind: 'BatchFetch' }>
    | Extract<PlanDraftNode, { kind: 'Island' }>
  > = [];
  collectExecutableNodes(root, nodes, {});
  const byId = new Map<string, (typeof nodes)[number]>();
  for (const h of nodes) {
    for (const id of h.completesIds?.length ? h.completesIds : h.id ? [h.id] : []) {
      byId.set(id, h);
    }
  }
  const memo = new Map<string, number>();
  const visiting = new Set<string>();
  let cyclic = false;
  const waveOf = (id: string): number => {
    if (memo.has(id)) {
      return memo.get(id)!;
    }
    if (visiting.has(id)) {
      cyclic = true;
      return 0;
    }
    visiting.add(id);
    const h = byId.get(id);
    let w = 0;
    if (h) {
      const deps = h.dependsOn;
      if (deps != null) {
        for (const d of deps) {
          w = Math.max(w, waveOf(d) + 1);
        }
      }
    }
    visiting.delete(id);
    memo.set(id, w);
    return w;
  };
  for (const id of byId.keys()) {
    waveOf(id);
  }
  return { waves: memo, cyclic };
}

export function countFoldableEntityNodes(root: PlanDraftNode): number {
  const nodes: Array<
    | Extract<PlanDraftNode, { kind: 'Fetch' }>
    | Extract<PlanDraftNode, { kind: 'BatchFetch' }>
    | Extract<PlanDraftNode, { kind: 'Island' }>
  > = [];
  collectExecutableNodes(root, nodes, {});
  return nodes.filter(isFoldableEntityNode).length;
}

/**
 * True when unioning `group`'s dependsOn would create a cycle through a node
 * outside the group (outside wait → … → group member). Folding would then
 * rely on stripDependsOnCycles to drop a wait and risk missing inputs.
 *
 * Walk every executable node (entity Fetch / BatchFetch / Island / root Fetch):
 * Island wait + continue-plan fetch can still close a cycle even when neither
 * endpoint is a foldable entity node.
 */
export function foldGroupWouldCreateDependsOnCycle(
  group: FoldableEntityNode[],
  nodeByCompletesId: Map<string, ExecutableNode>,
): boolean {
  const groupIds = new Set<string>();
  for (let i = 0; i < group.length; i++) {
    const ids = nodeCompletesIdList(group[i]!);
    for (let j = 0; j < ids.length; j++) {
      groupIds.add(ids[j]!);
    }
  }
  const outsideDeps = new Set<string>();
  for (const h of group) {
    const deps = h.dependsOn;
    if (deps == null || deps.length === 0) {
      continue;
    }
    for (const d of deps) {
      if (!groupIds.has(d)) {
        outsideDeps.add(d);
      }
    }
  }
  if (!outsideDeps.size) {
    return false;
  }
  const seen = new Set<string>();
  const stack = [...outsideDeps];
  while (stack.length) {
    const id = stack.pop()!;
    if (groupIds.has(id)) {
      return true;
    }
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const node = nodeByCompletesId.get(id);
    if (!node) {
      continue;
    }
    const nodeDeps = node.dependsOn;
    if (nodeDeps != null) {
      for (const d of nodeDeps) {
        stack.push(d);
      }
    }
  }
  return false;
}
