import type { SelectionSetNode } from 'graphql';
import { collectExecutableNodes, planHasCondition } from '../../../planDependencies.js';
import { neverRunIf } from '../../../runIf.js';
import type { PlanDraftNode, QueryPlanNode, StitchRunIf } from '../../../types.js';
import type { PlanCtx } from '../../resolveTo/deps.js';
import { isSkipOrIncludeDirective } from '../../selection/mergeFieldsOccupancy.js';
import { isEntityFetch } from './dependents.js';
import { fetchNeeds, type FetchNeed } from './fetchNeeds.js';
import { implies, type Need } from './need.js';

function hasConditions(selectionSet: SelectionSetNode): boolean {
  return selectionSet.selections.some(
    selection =>
      selection.directives?.some(isSkipOrIncludeDirective) ||
      ('selectionSet' in selection &&
        selection.selectionSet != null &&
        hasConditions(selection.selectionSet)),
  );
}

/** Set `neededIf`, unless `runIf` already says as much. */
function withNeed<T extends { runIf?: StitchRunIf; neededIf?: StitchRunIf }>(
  target: T,
  need: Need,
): T {
  return need === 'always' || (target.runIf != null && implies(target.runIf, need))
    ? target
    : { ...target, neededIf: need.length ? need : neverRunIf() };
}

/**
 * Give every entity fetch the condition under which something in it is needed: a field
 * that the client selects, or a fetch that waits for it. `@skip` and `@include` are not
 * looked at while fetches are planned and combined, so this runs once their final shape is
 * known and changes neither what they load nor how many there are.
 */
export function skipExcludedFetches(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  const { operation, fragments } = planCtx;
  if (
    !hasConditions(operation.selectionSet) &&
    !Object.values(fragments).some(fragment => hasConditions(fragment.selectionSet))
  ) {
    return root;
  }
  if (planHasCondition(root)) {
    return root;
  }
  const nodes: QueryPlanNode[] = [];
  collectExecutableNodes(root, nodes, {});
  const needs = new Map<PlanDraftNode, FetchNeed>(
    fetchNeeds(nodes, planCtx).map((need, i) => [nodes[i]!, need]),
  );
  const stamp = (node: PlanDraftNode): PlanDraftNode => {
    if (node.kind === 'Sequence' || node.kind === 'Parallel') {
      return { ...node, nodes: node.nodes.map(stamp) };
    }
    if (node.kind === 'Condition') {
      return node;
    }
    if (node.continue) {
      return { ...node, continue: stamp(node.continue) };
    }
    const fetchNeed = needs.get(node);
    if (fetchNeed == null || node.kind === 'Subscription' || !isEntityFetch(node)) {
      return node;
    }
    const stamped = withNeed(node, fetchNeed.need);
    return stamped.kind === 'BatchFetch'
      ? {
          ...stamped,
          aliases: stamped.aliases.map((alias, i) => withNeed(alias, fetchNeed.aliasNeeds[i]!)),
        }
      : stamped;
  };
  return stamp(root);
}
