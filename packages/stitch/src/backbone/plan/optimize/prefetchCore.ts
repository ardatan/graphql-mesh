import { Kind } from 'graphql';
import { collectExecutableHops } from '../../planSchedule.js';
import type { StitchPlanNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { selectionIsLeafOnly } from './batchShape.js';
import { keySelectionSetsForSubschema } from './dependsOnHelpers.js';
import { collectSelectedFieldNames } from './requires.js';

function entityKeyFieldNames(
  node: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  planCtx: PlanCtx,
): Set<string> {
  const names = new Set<string>();
  if (!node.entityTypeName) {
    return names;
  }
  const merged = planCtx.stitchingInfo.mergedTypes[node.entityTypeName];
  for (const keySel of keySelectionSetsForSubschema(merged, node.subschema)) {
    for (const sel of keySel.selections) {
      if (sel.kind === Kind.FIELD && sel.name.value !== '__typename') {
        names.add(sel.name.value);
      }
    }
  }
  return names;
}

type PrefetchDepHop =
  | Extract<StitchPlanNode, { kind: 'Fetch' }>
  | Extract<StitchPlanNode, { kind: 'BatchFetch' }>
  | Extract<StitchPlanNode, { kind: 'Island' }>;

function hopSelectsAny(hop: PrefetchDepHop, names: ReadonlySet<string>): boolean {
  if (!names.size) {
    return false;
  }
  if (hop.kind === 'Fetch') {
    const selected = collectSelectedFieldNames(hop.selectionSet);
    for (const name of names) {
      if (selected.has(name)) {
        return true;
      }
    }
    return false;
  }
  if (hop.kind === 'BatchFetch') {
    for (const alias of hop.aliases) {
      const selected = collectSelectedFieldNames(alias.selectionSet);
      for (const name of names) {
        if (selected.has(name)) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Mark leaf-only entity Fetches that mix root-depth and nested flatten paths
 * so syncTopo can start their HTTP after root producers only. Nested parents
 * still wait on the full dependsOn; the early HTTP seeds entity reuse so the
 * real hop can copy without a second upstream round-trip.
 *
 * Hop count is unchanged (prefetch is not a scheduled hop).
 */
export function annotateEntityPrefetch(root: StitchPlanNode, planCtx: PlanCtx): StitchPlanNode {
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

  const rewrite = (node: StitchPlanNode): StitchPlanNode => {
    if (node.kind === 'Sequence' || node.kind === 'Parallel') {
      return { ...node, nodes: node.nodes.map(rewrite) };
    }
    if (node.kind === 'Condition') {
      return {
        ...node,
        ifClause: node.ifClause ? rewrite(node.ifClause) : undefined,
        elseClause: node.elseClause ? rewrite(node.elseClause) : undefined,
      };
    }
    if (
      (node.kind === 'Fetch' || node.kind === 'BatchFetch' || node.kind === 'Island') &&
      node.continue
    ) {
      return { ...node, continue: rewrite(node.continue) };
    }
    if (node.kind !== 'Fetch' || !node.entityTypeName || !node.flattenPaths?.length) {
      return node;
    }
    if (node.rootField || node.contextArguments?.length || node.resolveToWrite) {
      return node;
    }
    if (!selectionIsLeafOnly(node.selectionSet)) {
      return node;
    }
    const rootPaths = node.flattenPaths.filter(p => p.length === 1);
    const nestedPaths = node.flattenPaths.filter(p => p.length > 1);
    if (!rootPaths.length || !nestedPaths.length) {
      return node;
    }
    const prefetchDeps: string[] = [];
    const keyFields = entityKeyFieldNames(node, planCtx);
    const laterSelects = collectSelectedFieldNames(node.selectionSet);
    const missingKeys = new Set<string>();
    for (const key of keyFields) {
      if (!laterSelects.has(key)) {
        missingKeys.add(key);
      }
    }
    for (const depId of node.dependsOn ?? []) {
      const src = byId.get(depId);
      if (src?.kind === 'Fetch' && src.rootField) {
        const name = src.rootField.name.value;
        if (rootPaths.some(p => p[0] === name)) {
          prefetchDeps.push(depId);
          continue;
        }
      }
      // Wait for hops that supply an entity key this Fetch does not select
      // itself. Prefetch HTTP before that key exists fails satisfiability.
      if (src && hopSelectsAny(src, missingKeys)) {
        prefetchDeps.push(depId);
      }
    }
    if (!prefetchDeps.length) {
      return node;
    }
    const fullDeps = node.dependsOn ?? [];
    if (prefetchDeps.length >= fullDeps.length) {
      return node;
    }
    return {
      ...node,
      prefetchDependsOn: prefetchDeps,
      prefetchFlattenPaths: rootPaths,
    };
  };

  return rewrite(root);
}
