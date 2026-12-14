import { Kind } from 'graphql';
import { collectExecutableNodes } from '../../planDependencies.js';
import type { QueryPlanBuildNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { selectionIsLeafOnly } from './batchShape.js';
import { keySelectionSetsForSubschema } from './dependsOnHelpers.js';
import { collectSelectedFieldNames } from './requires.js';

function entityKeyFieldNames(
  node: Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>,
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

type PrefetchDepNode =
  | Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>
  | Extract<QueryPlanBuildNode, { kind: 'BatchFetchNode' }>
  | Extract<QueryPlanBuildNode, { kind: 'IslandNode' }>;

function nodeSelectsAny(node: PrefetchDepNode, names: ReadonlySet<string>): boolean {
  if (!names.size) {
    return false;
  }
  if (node.kind === 'FetchNode') {
    const selected = collectSelectedFieldNames(node.selectionSet);
    for (const name of names) {
      if (selected.has(name)) {
        return true;
      }
    }
    return false;
  }
  if (node.kind === 'BatchFetchNode') {
    for (const alias of node.aliases) {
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
 * real node can copy without a second upstream round-trip.
 *
 * Node count is unchanged (prefetch is not a scheduled node).
 */
export function annotateEntityPrefetch(
  root: QueryPlanBuildNode,
  planCtx: PlanCtx,
): QueryPlanBuildNode {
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

  const rewrite = (node: QueryPlanBuildNode): QueryPlanBuildNode => {
    if (node.kind === 'Sequence' || node.kind === 'Parallel') {
      return { ...node, nodes: node.nodes.map(rewrite) };
    }
    if (node.kind === 'ConditionNode') {
      return {
        ...node,
        ifClause: node.ifClause ? rewrite(node.ifClause) : undefined,
        elseClause: node.elseClause ? rewrite(node.elseClause) : undefined,
      };
    }
    if (
      (node.kind === 'FetchNode' || node.kind === 'BatchFetchNode' || node.kind === 'IslandNode') &&
      node.continue
    ) {
      return { ...node, continue: rewrite(node.continue) };
    }
    if (node.kind !== 'FetchNode' || !node.entityTypeName || !node.flattenPaths?.length) {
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
      if (src?.kind === 'FetchNode' && src.rootField) {
        const name = src.rootField.name.value;
        if (rootPaths.some(p => p[0] === name)) {
          prefetchDeps.push(depId);
          continue;
        }
      }
      // Wait for nodes that supply an entity key this Fetch does not select
      // itself. Prefetch HTTP before that key exists fails satisfiability.
      if (src && nodeSelectsAny(src, missingKeys)) {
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
