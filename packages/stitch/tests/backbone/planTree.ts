import type {
  PlanDraftNode,
  QueryPlan,
  QueryPlanNode,
  QueryPlanSubscriptionNode,
} from '../../src/backbone/types';

/**
 * Rebuild a walkable tree from the compiled node list.
 * Tests inspect plan shape through this helper; the planner does not keep root.
 */
export function planTree(plan: QueryPlan): PlanDraftNode {
  if (plan.plan.subscription) {
    return plan.plan.subscription;
  }
  const nodes = plan.plan.nodes;
  const nested = new Set<PlanDraftNode>();
  const markContinue = (node: PlanDraftNode | undefined): void => {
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
    if (node.kind === 'Condition') {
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

/** Unwrap Parallel/Condition wrappers to the root Subscription node, if any. */
export function findRootSubscription(node: PlanDraftNode): QueryPlanSubscriptionNode | null {
  if (node.kind === 'Subscription') {
    return node;
  }
  if (node.kind === 'Parallel' || node.kind === 'Sequence') {
    for (const child of node.nodes) {
      const found = findRootSubscription(child);
      if (found) {
        return found;
      }
    }
    return null;
  }
  if (node.kind === 'Condition') {
    return (
      (node.ifClause ? findRootSubscription(node.ifClause) : null) ??
      (node.elseClause ? findRootSubscription(node.elseClause) : null)
    );
  }
  return null;
}
