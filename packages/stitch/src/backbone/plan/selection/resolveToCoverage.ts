import type { QueryPlanBuildNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { compileFieldCoverage } from './coverage.js';

function stampFetch(
  node: Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>,
): Extract<QueryPlanBuildNode, { kind: 'FetchNode' }> {
  if (node.resolveToWrite == null) {
    return node;
  }
  const delegated = node.rootField ?? node.resolveToWrite.clientFieldNode;
  return {
    ...node,
    delegatedCoverage: compileFieldCoverage(delegated, true),
    neededCoverage: compileFieldCoverage(node.resolveToWrite.clientFieldNode, false),
  };
}

function stampBatch(
  node: Extract<QueryPlanBuildNode, { kind: 'BatchFetchNode' }>,
): Extract<QueryPlanBuildNode, { kind: 'BatchFetchNode' }> {
  if (node.resolveToBatch == null) {
    return node;
  }
  const delegated = node.resolveToBatch.rootField ?? node.resolveToBatch.clientFieldNode;
  return {
    ...node,
    delegatedCoverage: compileFieldCoverage(delegated, true),
    neededCoverage: compileFieldCoverage(node.resolveToBatch.clientFieldNode, false),
  };
}

/** Stamp resolveTo coverage trees after node selections are final. */
export function stampResolveToCoverage(
  root: QueryPlanBuildNode,
  _planCtx: PlanCtx,
): QueryPlanBuildNode {
  if (root.kind === 'Sequence' || root.kind === 'Parallel') {
    return {
      kind: root.kind,
      nodes: root.nodes.map(node => stampResolveToCoverage(node, _planCtx)),
    };
  }
  if (root.kind === 'ConditionNode') {
    return {
      ...root,
      ifClause: root.ifClause ? stampResolveToCoverage(root.ifClause, _planCtx) : undefined,
      elseClause: root.elseClause ? stampResolveToCoverage(root.elseClause, _planCtx) : undefined,
    };
  }
  if (root.kind === 'IslandNode' || root.kind === 'SubscriptionNode') {
    return root.continue
      ? { ...root, continue: stampResolveToCoverage(root.continue, _planCtx) }
      : root;
  }
  if (root.kind === 'FetchNode') {
    const stamped = stampFetch(root);
    return stamped.continue
      ? { ...stamped, continue: stampResolveToCoverage(stamped.continue, _planCtx) }
      : stamped;
  }
  if (root.kind === 'BatchFetchNode') {
    const stamped = stampBatch(root);
    return stamped.continue
      ? { ...stamped, continue: stampResolveToCoverage(stamped.continue, _planCtx) }
      : stamped;
  }
  return root;
}
