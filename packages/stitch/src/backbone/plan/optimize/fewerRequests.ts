import { Kind, type SelectionSetNode } from 'graphql';
import { collectExecutableNodes } from '../../planDependencies.js';
import type { PlanDraftNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import type { ExecutableNode } from './nodeTypes.js';
import { dropUnneededSiblingWaits } from './siblingWaits.js';

type PlanTransform = (node: PlanDraftNode, planCtx: PlanCtx) => PlanDraftNode;

/**
 * Runs `stages` with and without the waits that `dropUnneededSiblingWaits` removes, and
 * keeps the plan that needs fewer requests.
 */
export function foldWithFewerRequests(stages: readonly PlanTransform[]): PlanTransform {
  return (root, planCtx) => {
    const run = (node: PlanDraftNode) => stages.reduce((next, stage) => stage(next, planCtx), node);
    const kept = run(root);
    const dropped = dropUnneededSiblingWaits(root, planCtx);
    if (dropped === root) {
      return kept;
    }
    const fewer = run(dropped);
    return requestCount(fewer) < requestCount(kept) ? fewer : kept;
  };
}

/** Nodes that run only for some values of the variables count half. */
function requestCount(root: PlanDraftNode): number {
  const nodes: ExecutableNode[] = [];
  collectExecutableNodes(root, nodes, {});
  let count = 0;
  for (const node of nodes) {
    if (node.kind === 'BatchFetch' && !node.resolveToBatch && node.aliases.length > 1) {
      const { aliases } = node;
      const oneRequest =
        aliases.some(alias => alias.entityTypeName !== aliases[0]!.entityTypeName) ||
        aliases.every(alias => isLeafOnly(alias.selectionSet));
      if (!oneRequest) {
        for (const alias of aliases) {
          count += alias.runIf || node.runIf ? 0.5 : 1;
        }
        continue;
      }
      count += node.runIf || aliases.every(alias => alias.runIf) ? 0.5 : 1;
      continue;
    }
    count += node.runIf ? 0.5 : 1;
  }
  return count;
}

function isLeafOnly(selectionSet: SelectionSetNode): boolean {
  return selectionSet.selections.every(sel => {
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      return isLeafOnly(sel.selectionSet);
    }
    return (
      sel.kind === Kind.FIELD &&
      (sel.name.value === '__typename' || (!sel.selectionSet && !sel.arguments?.length))
    );
  });
}
