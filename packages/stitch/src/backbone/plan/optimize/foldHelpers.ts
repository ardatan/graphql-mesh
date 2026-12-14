import type { Subschema } from '@graphql-tools/delegate';
import { collectExecutableNodes } from '../../planDependencies.js';
import type { PathSegment, QueryPlanBuildNode } from '../../types.js';
import type { EntityFetchNode, ExecutableNode, FoldableEntityNode } from './nodeTypes.js';
import { fetchFlattenPaths, islandFlattenPaths } from './paths.js';

export function isEntityFetchNode(n: QueryPlanBuildNode): n is EntityFetchNode {
  return n.kind === 'FetchNode' && Boolean(n.entityTypeName) && !n.rootField;
}

export function isFoldableEntityNode(n: QueryPlanBuildNode): n is FoldableEntityNode {
  // `@resolveTo` BatchFetch (resolveToBatch) is not an entity merge node.
  return isEntityFetchNode(n) || (n.kind === 'BatchFetchNode' && !n.resolveToBatch);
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
): Extract<QueryPlanBuildNode, { kind: 'BatchFetchNode' }>['aliases'][number] {
  const completesIds = nodeCompletesIdList(g);
  return {
    alias: `_e${index}`,
    entityTypeName: g.entityTypeName,
    selectionSet: g.selectionSet,
    flattenPaths: fetchFlattenPaths(g),
    runIf: g.runIf,
    ...(completesIds.length ? { completesIds } : {}),
  };
}

export function nodeCompletesIdList(node: { id?: string; completesIds?: string[] }): string[] {
  if (node.completesIds?.length) {
    return [...node.completesIds];
  }
  return node.id ? [node.id] : [];
}

/**
 * Copy union of source nodes' id / completesIds / dependsOn onto a collapsed
 * Fetch (tryUnion / mergeMultiPath / covering coalesce). Without this, same-type
 * coalescing after BatchFetch expansion drops dependencies meta and mixed
 * Parallel(ordinary, contextual) children can lack an `id`.
 */
export function mergeNodeDependencyMeta(
  node: Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>,
  sources: ReadonlyArray<{ id?: string; completesIds?: string[]; dependsOn?: string[] }>,
): Extract<QueryPlanBuildNode, { kind: 'FetchNode' }> {
  const completesIds = [...new Set(sources.flatMap(nodeCompletesIdList))];
  const dependsOn = new Set<string>();
  for (const h of sources) {
    for (const d of h.dependsOn ?? []) {
      dependsOn.add(d);
    }
  }
  for (const id of completesIds) {
    dependsOn.delete(id);
  }
  const depList = [...dependsOn];
  return {
    ...node,
    id: node.id ?? completesIds[0],
    completesIds: completesIds.length ? completesIds : node.completesIds,
    dependsOn: depList.length ? depList : node.dependsOn,
  };
}

/** Flatten paths this node writes into (Fetch / Island / BatchFetch aliases). */
export function nodeFlattenPaths(node: ExecutableNode): PathSegment[][] {
  if (node.kind === 'FetchNode') {
    return fetchFlattenPaths(node);
  }
  if (node.kind === 'IslandNode') {
    return islandFlattenPaths(node);
  }
  return node.aliases.flatMap(a => (a.flattenPaths?.length ? a.flattenPaths.map(p => [...p]) : []));
}

export function earliestNodeWave(
  node: { dependsOn?: string[] },
  waveById: Map<string, number>,
): number {
  const deps = node.dependsOn ?? [];
  if (!deps.length) {
    return 0;
  }
  let w = 0;
  for (const d of deps) {
    w = Math.max(w, (waveById.get(d) ?? 0) + 1);
  }
  return w;
}

export function buildCompletesWaveMap(root: QueryPlanBuildNode): {
  waves: Map<string, number>;
  cyclic: boolean;
} {
  const nodes: Array<
    | Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>
    | Extract<QueryPlanBuildNode, { kind: 'BatchFetchNode' }>
    | Extract<QueryPlanBuildNode, { kind: 'IslandNode' }>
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
      for (const d of h.dependsOn ?? []) {
        w = Math.max(w, waveOf(d) + 1);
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

export function countFoldableEntityNodes(root: QueryPlanBuildNode): number {
  const nodes: Array<
    | Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>
    | Extract<QueryPlanBuildNode, { kind: 'BatchFetchNode' }>
    | Extract<QueryPlanBuildNode, { kind: 'IslandNode' }>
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
  const groupIds = new Set(group.flatMap(nodeCompletesIdList));
  const outsideDeps = new Set<string>();
  for (const h of group) {
    for (const d of h.dependsOn ?? []) {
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
    for (const d of node.dependsOn ?? []) {
      stack.push(d);
    }
  }
  return false;
}
