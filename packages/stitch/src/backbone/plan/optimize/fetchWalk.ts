import type { QueryPlanBuildNode } from '../../types.js';

export type FetchOccurrence =
  | {
      kind: 'FetchNode';
      node: Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>;
    }
  | {
      kind: 'BatchAlias';
      node: Extract<QueryPlanBuildNode, { kind: 'BatchFetchNode' }>;
      aliasIndex: number;
      synthetic: Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>;
    };

/**
 * Visit Fetch / BatchFetch-alias occurrences in plan-tree order. Shared by
 * {@link collectExecutableFetches} and dependency assignment so ordinals stay
 * aligned (continuations, Condition branches, Sequence/Parallel children).
 * One entry per occurrence — not deduped by node identity.
 */
export function forEachExecutableFetchOccurrence(
  node: QueryPlanBuildNode,
  visit: (occurrence: FetchOccurrence) => void,
): void {
  if (node.kind === 'FetchNode') {
    visit({ kind: 'FetchNode', node });
    if (node.continue) {
      forEachExecutableFetchOccurrence(node.continue, visit);
    }
    return;
  }
  if (node.kind === 'BatchFetchNode') {
    for (let aliasIndex = 0; aliasIndex < node.aliases.length; aliasIndex++) {
      const alias = node.aliases[aliasIndex]!;
      visit({
        kind: 'BatchAlias',
        node,
        aliasIndex,
        synthetic: {
          kind: 'FetchNode',
          subschema: node.subschema,
          entityTypeName: alias.entityTypeName,
          selectionSet: alias.selectionSet,
          flattenPaths: alias.flattenPaths,
        },
      });
    }
    if (node.continue) {
      forEachExecutableFetchOccurrence(node.continue, visit);
    }
    return;
  }
  if (node.kind === 'IslandNode' || node.kind === 'SubscriptionNode') {
    if (node.continue) {
      forEachExecutableFetchOccurrence(node.continue, visit);
    }
    return;
  }
  if (node.kind === 'ConditionNode') {
    if (node.ifClause) {
      forEachExecutableFetchOccurrence(node.ifClause, visit);
    }
    if (node.elseClause) {
      forEachExecutableFetchOccurrence(node.elseClause, visit);
    }
    return;
  }
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    for (const child of node.nodes) {
      forEachExecutableFetchOccurrence(child, visit);
    }
  }
}
