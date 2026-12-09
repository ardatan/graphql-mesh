import type { StitchPlanNode } from '../../types.js';

export type FetchOccurrence =
  | {
      kind: 'Fetch';
      node: Extract<StitchPlanNode, { kind: 'Fetch' }>;
    }
  | {
      kind: 'BatchAlias';
      node: Extract<StitchPlanNode, { kind: 'BatchFetch' }>;
      aliasIndex: number;
      synthetic: Extract<StitchPlanNode, { kind: 'Fetch' }>;
    };

/**
 * Visit Fetch / BatchFetch-alias occurrences in plan-tree order. Shared by
 * {@link collectExecutableFetches} and dependency assignment so ordinals stay
 * aligned (continuations, Condition branches, Sequence/Parallel children).
 * One entry per occurrence — not deduped by node identity.
 */
export function forEachExecutableFetchOccurrence(
  node: StitchPlanNode,
  visit: (occurrence: FetchOccurrence) => void,
): void {
  if (node.kind === 'Fetch') {
    visit({ kind: 'Fetch', node });
    if (node.continue) {
      forEachExecutableFetchOccurrence(node.continue, visit);
    }
    return;
  }
  if (node.kind === 'BatchFetch') {
    for (let aliasIndex = 0; aliasIndex < node.aliases.length; aliasIndex++) {
      const alias = node.aliases[aliasIndex]!;
      visit({
        kind: 'BatchAlias',
        node,
        aliasIndex,
        synthetic: {
          kind: 'Fetch',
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
  if (node.kind === 'Island' || node.kind === 'Subscription') {
    if (node.continue) {
      forEachExecutableFetchOccurrence(node.continue, visit);
    }
    return;
  }
  if (node.kind === 'Condition') {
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
