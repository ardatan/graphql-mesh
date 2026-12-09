import type { Subschema } from '@graphql-tools/delegate';
import { collectExecutableHops } from '../../planSchedule.js';
import type { PathSegment, StitchPlanNode } from '../../types.js';
import type { EntityFetchHop, ExecutableHop, FoldableEntityHop } from './hopTypes.js';
import { fetchFlattenPaths, islandFlattenPaths } from './paths.js';

export function isEntityFetchHop(n: StitchPlanNode): n is EntityFetchHop {
  return n.kind === 'Fetch' && Boolean(n.entityTypeName) && !n.rootField;
}

export function isFoldableEntityHop(n: StitchPlanNode): n is FoldableEntityHop {
  // `@resolveTo` BatchFetch (resolveToBatch) is not an entity merge hop.
  return isEntityFetchHop(n) || (n.kind === 'BatchFetch' && !n.resolveToBatch);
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

export function batchAliasFromEntityHop(
  g: EntityFetchHop,
  index: number,
): Extract<StitchPlanNode, { kind: 'BatchFetch' }>['aliases'][number] {
  const completesIds = hopCompletesIdList(g);
  return {
    alias: `_e${index}`,
    entityTypeName: g.entityTypeName,
    selectionSet: g.selectionSet,
    flattenPaths: fetchFlattenPaths(g),
    runIf: g.runIf,
    ...(completesIds.length ? { completesIds } : {}),
  };
}

export function hopCompletesIdList(hop: { id?: string; completesIds?: string[] }): string[] {
  if (hop.completesIds?.length) {
    return [...hop.completesIds];
  }
  return hop.id ? [hop.id] : [];
}

/**
 * Copy union of source hops' id / completesIds / dependsOn onto a collapsed
 * Fetch (tryUnion / mergeMultiPath / covering coalesce). Without this, same-type
 * coalescing after BatchFetch expansion drops schedule meta and mixed
 * Parallel(ordinary, contextual) children can lack an `id`.
 */
export function mergeHopScheduleMeta(
  hop: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  sources: ReadonlyArray<{ id?: string; completesIds?: string[]; dependsOn?: string[] }>,
): Extract<StitchPlanNode, { kind: 'Fetch' }> {
  const completesIds = [...new Set(sources.flatMap(hopCompletesIdList))];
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
    ...hop,
    id: hop.id ?? completesIds[0],
    completesIds: completesIds.length ? completesIds : hop.completesIds,
    dependsOn: depList.length ? depList : hop.dependsOn,
  };
}

/** Flatten paths this hop writes into (Fetch / Island / BatchFetch aliases). */
export function hopFlattenPaths(hop: ExecutableHop): PathSegment[][] {
  if (hop.kind === 'Fetch') {
    return fetchFlattenPaths(hop);
  }
  if (hop.kind === 'Island') {
    return islandFlattenPaths(hop);
  }
  return hop.aliases.flatMap(a => (a.flattenPaths?.length ? a.flattenPaths.map(p => [...p]) : []));
}

export function earliestHopWave(
  hop: { dependsOn?: string[] },
  waveById: Map<string, number>,
): number {
  const deps = hop.dependsOn ?? [];
  if (!deps.length) {
    return 0;
  }
  let w = 0;
  for (const d of deps) {
    w = Math.max(w, (waveById.get(d) ?? 0) + 1);
  }
  return w;
}

export function buildCompletesWaveMap(root: StitchPlanNode): {
  waves: Map<string, number>;
  cyclic: boolean;
} {
  const hops: Array<
    | Extract<StitchPlanNode, { kind: 'Fetch' }>
    | Extract<StitchPlanNode, { kind: 'BatchFetch' }>
    | Extract<StitchPlanNode, { kind: 'Island' }>
  > = [];
  collectExecutableHops(root, hops, {});
  const byId = new Map<string, (typeof hops)[number]>();
  for (const h of hops) {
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

export function countFoldableEntityHops(root: StitchPlanNode): number {
  const hops: Array<
    | Extract<StitchPlanNode, { kind: 'Fetch' }>
    | Extract<StitchPlanNode, { kind: 'BatchFetch' }>
    | Extract<StitchPlanNode, { kind: 'Island' }>
  > = [];
  collectExecutableHops(root, hops, {});
  return hops.filter(isFoldableEntityHop).length;
}

/**
 * True when unioning `group`'s dependsOn would create a cycle through a hop
 * outside the group (outside wait → … → group member). Folding would then
 * rely on stripDependsOnCycles to drop a wait and risk missing inputs.
 *
 * Walk every executable hop (entity Fetch / BatchFetch / Island / root Fetch):
 * Island wait + continue-plan fetch can still close a cycle even when neither
 * endpoint is a foldable entity hop.
 */
export function foldGroupWouldCreateDependsOnCycle(
  group: FoldableEntityHop[],
  hopByCompletesId: Map<string, ExecutableHop>,
): boolean {
  const groupIds = new Set(group.flatMap(hopCompletesIdList));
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
    const hop = hopByCompletesId.get(id);
    if (!hop) {
      continue;
    }
    for (const d of hop.dependsOn ?? []) {
      stack.push(d);
    }
  }
  return false;
}
