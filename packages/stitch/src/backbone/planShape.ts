import type { QueryPlanBuildNode } from './types.js';

/**
 * Collapse Sequence/Parallel into a flat bag. Execution ignores tree barriers;
 * dependsOn already encodes order. Condition and Island.continue stay nested.
 */
export function flattenPlanControlFlow(node: QueryPlanBuildNode): QueryPlanBuildNode {
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    const flat: QueryPlanBuildNode[] = [];
    for (const child of node.nodes) {
      const next = flattenPlanControlFlow(child);
      if (next.kind === 'Sequence' || next.kind === 'Parallel') {
        flat.push(...next.nodes);
      } else {
        flat.push(next);
      }
    }
    if (flat.length === 0) {
      // Fresh writable Parallel — do not return shared frozen EMPTY_PARALLEL
      // (callers may push into nodes; that would throw on the frozen sentinel).
      return { kind: 'Parallel', nodes: [] };
    }
    if (flat.length === 1) {
      return flat[0]!;
    }
    return { kind: 'Parallel', nodes: flat };
  }
  if (node.kind === 'ConditionNode') {
    return {
      ...node,
      ifClause: node.ifClause ? flattenPlanControlFlow(node.ifClause) : undefined,
      elseClause: node.elseClause ? flattenPlanControlFlow(node.elseClause) : undefined,
    };
  }
  if (
    node.kind === 'IslandNode' ||
    node.kind === 'SubscriptionNode' ||
    (node.kind === 'FetchNode' && node.continue) ||
    (node.kind === 'BatchFetchNode' && node.continue)
  ) {
    return {
      ...node,
      continue: node.continue ? flattenPlanControlFlow(node.continue) : undefined,
    };
  }
  return node;
}

/** True when the node (or a descendant bag) is still Sequence. */
export function planHasSequence(node: QueryPlanBuildNode): boolean {
  if (node.kind === 'Sequence') {
    return true;
  }
  if (node.kind === 'Parallel') {
    return node.nodes.some(planHasSequence);
  }
  if (node.kind === 'ConditionNode') {
    return (
      (node.ifClause != null && planHasSequence(node.ifClause)) ||
      (node.elseClause != null && planHasSequence(node.elseClause))
    );
  }
  if (
    (node.kind === 'IslandNode' ||
      node.kind === 'FetchNode' ||
      node.kind === 'BatchFetchNode' ||
      node.kind === 'SubscriptionNode') &&
    node.continue
  ) {
    return planHasSequence(node.continue);
  }
  return false;
}
