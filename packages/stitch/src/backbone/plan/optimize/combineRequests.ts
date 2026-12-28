import { preparePlanDocuments } from '../../preparePlanDocuments.js';
import type { PlanDraftNode, QueryPlanNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { stampLeafKeySelections } from '../selection/leafKeys.js';
import { stampReuseSelections } from '../selection/reuse.js';
import { stampStitchKeyInjects } from '../selection/stitchKeys.js';
import { stampStitchTypenameInjects } from '../selection/stitchTypenames.js';
import { stampExecuteFacts } from '../stampExecuteFacts.js';
import { expandFoldableToEntityFetches, withFoldDependencyMeta } from './foldCore.js';
import { isFoldableEntityNode } from './foldHelpers.js';
import type { FoldableEntityNode } from './nodeTypes.js';
import { collapseSameSubschemaEntityFetches } from './peelCore.js';

/**
 * Build the one request that sends every fetch of a `combineGroup` (see `combineFetches.ts`).
 * Returns one node per group, indexed by group. A group whose fetches a branch leaves out gets a
 * placeholder that execute never sends.
 */
export function buildCombinedRequests(
  nodes: readonly QueryPlanNode[],
  planCtx: PlanCtx,
): QueryPlanNode[] | undefined {
  const groups = new Map<number, FoldableEntityNode[]>();
  for (const node of nodes) {
    if (isFoldableEntityNode(node) && node.combineGroup != null) {
      const members = groups.get(node.combineGroup);
      if (members) {
        members.push(node);
      } else {
        groups.set(node.combineGroup, [node]);
      }
    }
  }
  if (!groups.size) {
    return undefined;
  }
  const requests: QueryPlanNode[] = [];
  for (const [group, members] of groups) {
    requests[group] =
      members.length > 1 ? combinedRequest(members, planCtx) : (members[0] as QueryPlanNode);
  }
  return requests;
}

function combinedRequest(members: FoldableEntityNode[], planCtx: PlanCtx): QueryPlanNode {
  let node: PlanDraftNode = withFoldDependencyMeta(
    collapseSameSubschemaEntityFetches(
      planCtx.stitchingInfo,
      members.flatMap(expandFoldableToEntityFetches),
      planCtx,
    ),
    members,
  );
  node = preparePlanDocuments(node, planCtx);
  node = stampExecuteFacts(node, planCtx);
  node = stampLeafKeySelections(node);
  node = stampReuseSelections(node);
  node = stampStitchKeyInjects(node, planCtx);
  node = stampStitchTypenameInjects(node, planCtx);
  return node as QueryPlanNode;
}
