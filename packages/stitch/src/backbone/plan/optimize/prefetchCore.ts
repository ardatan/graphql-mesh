import { Kind } from 'graphql';
import { collectExecutableNodes } from '../../planDependencies.js';
import type { PlanDraftNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { selectionIsLeafOnly } from './batchShape.js';
import { keySelectionSetsForSubschema } from './dependsOnHelpers.js';
import { collectSelectedFieldNames, collectTopLevelFieldNames } from './requires.js';

function entityKeyFieldNames(
  node: Extract<PlanDraftNode, { kind: 'Fetch' }>,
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
  | Extract<PlanDraftNode, { kind: 'Fetch' }>
  | Extract<PlanDraftNode, { kind: 'BatchFetch' }>
  | Extract<PlanDraftNode, { kind: 'Island' }>;

function nodeSelectsAny(node: PrefetchDepNode, names: ReadonlySet<string>): boolean {
  if (!names.size) {
    return false;
  }
  if (node.kind === 'Fetch') {
    const selected = collectSelectedFieldNames(node.selectionSet);
    for (const name of names) {
      if (selected.has(name)) {
        return true;
      }
    }
    return false;
  }
  if (node.kind === 'BatchFetch') {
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
export function annotateEntityPrefetch(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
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

  const rewrite = (node: PlanDraftNode): PlanDraftNode => {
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
    const laterSelects = collectTopLevelFieldNames(node.selectionSet);
    const missingKeys = new Set<string>();
    for (const key of keyFields) {
      if (!laterSelects.has(key)) {
        missingKeys.add(key);
      }
    }
    const nodeDependsOn = node.dependsOn;
    if (nodeDependsOn == null) {
      return node;
    }
    for (const depId of nodeDependsOn) {
      const src = byId.get(depId);
      if (src?.kind === 'Fetch' && src.rootField) {
        const fields = src.rootFields?.length ? src.rootFields : [src.rootField];
        if (fields.some(field => rootPaths.some(p => p[0] === field.name.value))) {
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
    const fullDeps = node.dependsOn;
    if (fullDeps == null || prefetchDeps.length >= fullDeps.length) {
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
