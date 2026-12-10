import type { StitchPlanNode } from '../types.js';

const allowsByRoot = new WeakMap<StitchPlanNode, boolean>();

/**
 * True when the stitch plan has no `@resolveTo` / `@fromContext` hops and no
 * Island / Subscription nodes. Those paths share or fork execute objects
 * (resolver-owned caches, hop forks) across response sites; mutating them
 * during wire projection would leak writes. Plain federation / merge fetch
 * plans can strip and project in place.
 */
export function planAllowsInPlaceWireProjection(root: StitchPlanNode): boolean {
  const cached = allowsByRoot.get(root);
  if (cached != null) {
    return cached;
  }
  const allows = visit(root);
  allowsByRoot.set(root, allows);
  return allows;
}

function visit(node: StitchPlanNode): boolean {
  if (node.kind === 'Fetch') {
    if (node.resolveToWrite != null || (node.contextArguments?.length ?? 0) > 0) {
      return false;
    }
    return node.continue == null || visit(node.continue);
  }
  if (node.kind === 'BatchFetch') {
    if (node.resolveToBatch != null || (node.contextArguments?.length ?? 0) > 0) {
      return false;
    }
    for (const alias of node.aliases) {
      if ((alias.contextArguments?.length ?? 0) > 0) {
        return false;
      }
    }
    return node.continue == null || visit(node.continue);
  }
  // Island / Subscription results are resolver-owned (may be cached objects).
  // In-place strip would delete fields from those shared values.
  if (node.kind === 'Island' || node.kind === 'Subscription') {
    return false;
  }
  if (node.kind === 'Condition') {
    if (node.ifClause != null && !visit(node.ifClause)) {
      return false;
    }
    if (node.elseClause != null && !visit(node.elseClause)) {
      return false;
    }
    return true;
  }
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    for (const child of node.nodes) {
      if (!visit(child)) {
        return false;
      }
    }
  }
  return true;
}
