import type { StitchPlan, StitchPlanHop, StitchPlanNode } from '../../src/backbone/types';

/**
 * Rebuild a walkable tree from the compiled hop list.
 * Tests inspect plan shape through this helper; the planner does not keep root.
 */
export function planTree(plan: StitchPlan): StitchPlanNode {
  if (plan.plan.subscription) {
    return plan.plan.subscription;
  }
  const hops = plan.plan.hops;
  const nested = new Set<StitchPlanNode>();
  const markContinue = (node: StitchPlanNode | undefined): void => {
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
  for (const hop of hops) {
    if ('continue' in hop) {
      markContinue(hop.continue);
    }
  }
  const top = hops.filter(hop => !nested.has(hop));
  if (top.length === 0) {
    return { kind: 'Parallel', nodes: [] };
  }
  if (top.length === 1) {
    return top[0]!;
  }
  return { kind: 'Parallel', nodes: top as StitchPlanHop[] };
}
