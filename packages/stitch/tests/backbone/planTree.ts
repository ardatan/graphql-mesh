import type { QueryPlan, QueryPlanNode, QueryPlanBuildNode } from '../../src/backbone/types';

/**
 * Rebuild a walkable tree from the compiled node list.
 * Tests inspect plan shape through this helper; the planner does not keep root.
 */
export function planTree(plan: QueryPlan): QueryPlanBuildNode {
  if (plan.plan.subscription) {
    return plan.plan.subscription;
  }
  const nodes = plan.plan.nodes;
  const nested = new Set<QueryPlanBuildNode>();
  const markContinue = (node: QueryPlanBuildNode | undefined): void => {
    if (node == null || nested.has(node)) {
      return;
    }
    nested.add(node);
    if (node.kind === 'Parallel' || node.kind === 'Sequence') {
      for (const child of node.nodes) {
        markContinue(child);
      }
      return;
    }
    if (node.kind === 'ConditionNode') {
      markContinue(node.ifClause);
      markContinue(node.elseClause);
      return;
    }
    if ('continue' in node) {
      markContinue(node.continue);
    }
  };
  for (const node of nodes) {
    if ('continue' in node) {
      markContinue(node.continue);
    }
  }
  const top = nodes.filter(node => !nested.has(node));
  if (top.length === 0) {
    return { kind: 'Parallel', nodes: [] };
  }
  if (top.length === 1) {
    return top[0]!;
  }
  return { kind: 'Parallel', nodes: top as QueryPlanNode[] };
}
