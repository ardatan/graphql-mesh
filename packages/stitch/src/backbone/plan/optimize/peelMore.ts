import type { StitchingInfo } from '@graphql-tools/delegate';
import { orRunIf } from '../../runIf.js';
import type { StitchPlanNode } from '../../types.js';
import { allKnownSubschemas } from '../ownership.js';
import { mergeHopScheduleMeta } from './foldHelpers.js';
import { fetchFlattenPaths, toSeqOrSingle } from './paths.js';

export function mergeMultiPathFetches(
  fetches: Array<Extract<StitchPlanNode, { kind: 'Fetch' }>>,
): Extract<StitchPlanNode, { kind: 'Fetch' }> {
  const paths = fetches.flatMap(fetchFlattenPaths);
  const template = fetches[0]!;
  let runIf = template.runIf;
  for (let i = 1; i < fetches.length; i++) {
    runIf = orRunIf(runIf, fetches[i]!.runIf);
  }
  return mergeHopScheduleMeta(
    {
      kind: 'Fetch',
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
  node: StitchPlanNode,
  out: Array<Extract<StitchPlanNode, { kind: 'Fetch' }>>,
): void {
  if (node.kind === 'Fetch') {
    out.push(node);
    if (node.continue) {
      collectExecutableFetches(node.continue, out);
    }
    return;
  }
  if (node.kind === 'BatchFetch') {
    // Expand for reschedule input - shouldn't appear before reschedule.
    for (const alias of node.aliases) {
      out.push({
        kind: 'Fetch',
        subschema: node.subschema,
        entityTypeName: alias.entityTypeName,
        selectionSet: alias.selectionSet,
        flattenPaths: alias.flattenPaths,
      });
    }
    // Match assignDepsOnly: visit continue so counters stay aligned.
    if (node.continue) {
      collectExecutableFetches(node.continue, out);
    }
    return;
  }
  if (node.kind === 'Island' || node.kind === 'Subscription') {
    if (node.continue) {
      collectExecutableFetches(node.continue, out);
    }
    return;
  }
  if (node.kind === 'Condition') {
    if (node.ifClause) {
      collectExecutableFetches(node.ifClause, out);
    }
    if (node.elseClause) {
      collectExecutableFetches(node.elseClause, out);
    }
    return;
  }
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    for (const child of node.nodes) {
      collectExecutableFetches(child, out);
    }
  }
}

/**
 * One-level Hive peel: Parallel(Sequence(root,…), Sequence(root,…)) ->
 * Sequence(Parallel(roots), Parallel(rests)) when heads are independent
 * root Fetches. Does not peel entity hops (that starved overlapping work).
 */
export function peelRootParallelHeads(
  node: StitchPlanNode,
  stitchingInfo: StitchingInfo,
): StitchPlanNode {
  if (
    node.kind === 'Island' ||
    node.kind === 'Subscription' ||
    ((node.kind === 'Fetch' || node.kind === 'BatchFetch') && node.continue)
  ) {
    return node.continue
      ? {
          ...node,
          continue: peelRootParallelHeads(node.continue, stitchingInfo),
        }
      : node;
  }
  if (node.kind === 'Condition') {
    return {
      ...node,
      ifClause: node.ifClause ? peelRootParallelHeads(node.ifClause, stitchingInfo) : undefined,
      elseClause: node.elseClause
        ? peelRootParallelHeads(node.elseClause, stitchingInfo)
        : undefined,
    };
  }
  if (node.kind === 'Sequence') {
    return {
      kind: 'Sequence',
      nodes: node.nodes.map(c => peelRootParallelHeads(c, stitchingInfo)),
    };
  }
  if (node.kind !== 'Parallel' || node.nodes.length < 2) {
    return node.kind === 'Parallel' && node.nodes.length === 1
      ? peelRootParallelHeads(node.nodes[0]!, stitchingInfo)
      : node;
  }

  const children = node.nodes.map(c => peelRootParallelHeads(c, stitchingInfo));
  type Peel = { head: StitchPlanNode; rest: StitchPlanNode | null };
  const peels: Array<Peel | null> = children.map(child => {
    if (child.kind === 'Sequence' && child.nodes.length > 0) {
      const head = child.nodes[0]!;
      if (head.kind !== 'Fetch' || !head.rootField) {
        return null;
      }
      return {
        head,
        rest: child.nodes.length > 1 ? toSeqOrSingle(child.nodes.slice(1)) : null,
      };
    }
    if (child.kind === 'Fetch' && child.rootField) {
      return { head: child, rest: null };
    }
    return null;
  });
  if (peels.some(p => p == null) || !peels.some(p => p!.rest != null)) {
    return { kind: 'Parallel', nodes: children };
  }

  const heads = peels.map(p => p!.head);
  // Root heads never depend on each other via requires.
  const rests = peels.map(p => p!.rest).filter((r): r is StitchPlanNode => r != null);
  const next: StitchPlanNode[] = [{ kind: 'Parallel', nodes: heads }];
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
  hop: Extract<StitchPlanNode, { kind: 'BatchFetch' }>,
  aliasIndex: number,
): string[] {
  const alias = hop.aliases[aliasIndex]!;
  if (alias.completesIds?.length) {
    return [...alias.completesIds];
  }
  const nodeIds = hop.completesIds?.length ? hop.completesIds : hop.id ? [hop.id] : [];
  if (nodeIds.length === hop.aliases.length) {
    const id = nodeIds[aliasIndex];
    return id ? [id] : [];
  }
  // Mismatched counts without per-alias sets: do not assign by position
  // (that would steal another alias's id). Leave empty; callers keep node id.
  return [];
}
