import { Kind, type OperationDefinitionNode, type SelectionNode } from 'graphql';
import type { QueryPlan } from '../../types.js';
import { responseKeyOf } from '../optimize/rootCoverage.js';
import type { Fragments } from './document.js';

/**
 * Response names that `plan.operation` uses in place of the names of `operation`,
 * mapped back to those of `operation`. Empty when both use the same names.
 */
export function executedResponseKeys(
  operation: OperationDefinitionNode,
  fragments: Fragments,
  plan: QueryPlan,
): ReadonlyMap<string, string> {
  const keys = new Map<string, string>();
  if (plan.operation === operation && plan.fragments === fragments) {
    return keys;
  }
  const walk = (client: readonly SelectionNode[], executed: readonly SelectionNode[]) => {
    if (client === executed || client.length !== executed.length) {
      return;
    }
    client.forEach((selection, index) => {
      const other = executed[index]!;
      if (selection === other || selection.kind !== other.kind) {
        return;
      }
      if (selection.kind === Kind.FIELD && other.kind === Kind.FIELD) {
        const clientKey = responseKeyOf(selection);
        const executedKey = responseKeyOf(other);
        if (clientKey !== executedKey) {
          keys.set(executedKey, clientKey);
        }
      }
      if (
        selection.kind !== Kind.FRAGMENT_SPREAD &&
        other.kind !== Kind.FRAGMENT_SPREAD &&
        selection.selectionSet &&
        other.selectionSet
      ) {
        walk(selection.selectionSet.selections, other.selectionSet.selections);
      }
    });
  };
  walk(operation.selectionSet.selections, plan.operation.selectionSet.selections);
  for (const name in fragments) {
    const executed = plan.fragments[name];
    if (executed != null) {
      walk(fragments[name]!.selectionSet.selections, executed.selectionSet.selections);
    }
  }
  return keys;
}
