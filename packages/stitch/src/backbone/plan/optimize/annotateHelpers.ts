import type { QueryPlanBuildNode } from '../../types.js';

export function collectAnnotatedIds(node: QueryPlanBuildNode, out: string[]): void {
  if (node.kind === 'Fetch' || node.kind === 'BatchFetch' || node.kind === 'Island') {
    if (node.completesIds?.length) {
      out.push(...node.completesIds);
    } else if (node.id) {
      out.push(node.id);
    }
    if (
      (node.kind === 'Island' || node.kind === 'Fetch' || node.kind === 'BatchFetch') &&
      node.continue
    ) {
      collectAnnotatedIds(node.continue, out);
    }
    return;
  }
  if (node.kind === 'Subscription') {
    if (node.continue) {
      collectAnnotatedIds(node.continue, out);
    }
    return;
  }
  if (node.kind === 'Condition') {
    if (node.ifClause) {
      collectAnnotatedIds(node.ifClause, out);
    }
    if (node.elseClause) {
      collectAnnotatedIds(node.elseClause, out);
    }
    return;
  }
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    for (const child of node.nodes) {
      collectAnnotatedIds(child, out);
    }
  }
}
