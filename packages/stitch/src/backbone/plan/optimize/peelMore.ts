import type { StitchingInfo } from '@graphql-tools/delegate';
import { orRunIf } from '../../runIf.js';
import type { QueryPlanBuildNode } from '../../types.js';
import { allKnownSubschemas } from '../ownership.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { forEachExecutableFetchOccurrence } from './fetchWalk.js';
import { mergeNodeDependencyMeta } from './foldHelpers.js';
import { fetchFlattenPaths, toSeqOrSingle } from './paths.js';

export function mergeMultiPathFetches(
  fetches: Array<Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>>,
): Extract<QueryPlanBuildNode, { kind: 'FetchNode' }> {
  const paths = fetches.flatMap(fetchFlattenPaths);
  const template = fetches[0]!;
  let runIf = template.runIf;
  for (let i = 1; i < fetches.length; i++) {
    runIf = orRunIf(runIf, fetches[i]!.runIf);
  }
  return mergeNodeDependencyMeta(
    {
      kind: 'FetchNode',
      subschema: template.subschema,
      entityTypeName: template.entityTypeName,
      selectionSet: template.selectionSet,
      flattenPaths: paths,
      runIf,
    },
    fetches,
  );
}

export function collectExecutableFetches(
  node: QueryPlanBuildNode,
  out: Array<Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>>,
): void {
  forEachExecutableFetchOccurrence(node, occ => {
    if (occ.kind === 'FetchNode') {
      out.push(occ.node);
    } else {
      // Expand BatchFetch aliases for reschedule input - shouldn't appear before reschedule.
      out.push(occ.synthetic);
    }
  });
}

/**
 * One-level Hive peel: Parallel(Sequence(root,…), Sequence(root,…)) ->
 * Sequence(Parallel(roots), Parallel(rests)) when heads are independent
 * root Fetches. Does not peel entity nodes (that starved overlapping work).
 */
export function peelRootParallelHeads(
  node: QueryPlanBuildNode,
  planCtx: PlanCtx,
): QueryPlanBuildNode {
  const stitchingInfo = planCtx.stitchingInfo;
  if (
    node.kind === 'IslandNode' ||
    node.kind === 'SubscriptionNode' ||
    ((node.kind === 'FetchNode' || node.kind === 'BatchFetchNode') && node.continue)
  ) {
    return node.continue
      ? {
          ...node,
          continue: peelRootParallelHeads(node.continue, planCtx),
        }
      : node;
  }
  if (node.kind === 'ConditionNode') {
    return {
      ...node,
      ifClause: node.ifClause ? peelRootParallelHeads(node.ifClause, planCtx) : undefined,
      elseClause: node.elseClause ? peelRootParallelHeads(node.elseClause, planCtx) : undefined,
    };
  }
  if (node.kind === 'Sequence') {
    return {
      kind: 'Sequence',
      nodes: node.nodes.map(c => peelRootParallelHeads(c, planCtx)),
    };
  }
  if (node.kind !== 'Parallel' || node.nodes.length < 2) {
    return node.kind === 'Parallel' && node.nodes.length === 1
      ? peelRootParallelHeads(node.nodes[0]!, planCtx)
      : node;
  }

  const children = node.nodes.map(c => peelRootParallelHeads(c, planCtx));
  type Peel = { head: QueryPlanBuildNode; rest: QueryPlanBuildNode | null };
  const peels: Array<Peel | null> = children.map(child => {
    if (child.kind === 'Sequence' && child.nodes.length > 0) {
      const head = child.nodes[0]!;
      if (head.kind !== 'FetchNode' || !head.rootField) {
        return null;
      }
      return {
        head,
        rest: child.nodes.length > 1 ? toSeqOrSingle(child.nodes.slice(1)) : null,
      };
    }
    if (child.kind === 'FetchNode' && child.rootField) {
      return { head: child, rest: null };
    }
    return null;
  });
  if (peels.some(p => p == null) || !peels.some(p => p!.rest != null)) {
    return { kind: 'Parallel', nodes: children };
  }

  const heads = peels.map(p => p!.head);
  // Root heads never depend on each other via requires.
  const rests = peels.map(p => p!.rest).filter((r): r is QueryPlanBuildNode => r != null);
  const next: QueryPlanBuildNode[] = [{ kind: 'Parallel', nodes: heads }];
  if (rests.length === 1) {
    next.push(rests[0]!);
  } else if (rests.length > 1) {
    next.push({ kind: 'Parallel', nodes: rests });
  }
  return toSeqOrSingle(next);
}

/**
 * Resolve a type from any known subschema (prefer object/interface/union).
 */
export function resolveEntityGraphqlType(stitchingInfo: StitchingInfo, typeName: string) {
  for (const sub of allKnownSubschemas(stitchingInfo)) {
    const t = sub.schema.getType(typeName);
    if (t != null) {
      return t;
    }
  }
  return null;
}

/**
 * Resolve the completion IDs an expanded BatchFetch alias should carry.
 * Prefer per-alias `completesIds` (same-type coalesce folded into the batch).
 * Fall back to one node-level id per alias only when counts match.
 */
export function completesIdsForBatchAlias(
  node: Extract<QueryPlanBuildNode, { kind: 'BatchFetchNode' }>,
  aliasIndex: number,
): string[] {
  const alias = node.aliases[aliasIndex]!;
  if (alias.completesIds?.length) {
    return [...alias.completesIds];
  }
  const nodeIds = node.completesIds?.length ? node.completesIds : node.id ? [node.id] : [];
  if (nodeIds.length === node.aliases.length) {
    const id = nodeIds[aliasIndex];
    return id ? [id] : [];
  }
  // Mismatched counts without per-alias sets: do not assign by position
  // (that would steal another alias's id). Leave empty; callers keep node id.
  return [];
}
