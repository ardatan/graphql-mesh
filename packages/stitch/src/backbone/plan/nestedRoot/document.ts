import {
  Kind,
  OperationTypeNode,
  visit,
  type DirectiveNode,
  type DocumentNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type OperationDefinitionNode,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import type { QueryPlan } from '../../types.js';
import { collectRootFieldNodesPreservingSkipInclude } from '../complete/runIfRoot.js';
import { responseKeyOf } from '../optimize/rootCoverage.js';
import { selectionSetOf } from '../selection/setBasics.js';
import { filterVariableDefinitions } from '../selection/usedVariables.js';

export type Fragments = Record<string, FragmentDefinitionNode>;

/**
 * An operation with only the fragments and variables that `selections` use.
 * A mutation keeps every variable, so that all of them are checked before it writes.
 */
export function createOperationDocument(
  source: OperationDefinitionNode,
  operationType: OperationTypeNode,
  selections: readonly SelectionNode[],
  fragments: Fragments,
): { document: DocumentNode; operation: OperationDefinitionNode; fragments: Fragments } {
  const usedVariables = new Set<string>();
  const usedFragments: Fragments = Object.create(null);
  const collectUsed = (node: SelectionSetNode | FragmentDefinitionNode | DirectiveNode) => {
    visit(node, {
      Variable: variable => {
        usedVariables.add(variable.name.value);
      },
      FragmentSpread: ({ name }) => {
        const fragment = fragments[name.value];
        if (fragment != null && usedFragments[name.value] == null) {
          usedFragments[name.value] = fragment;
          collectUsed(fragment);
        }
      },
    });
  };
  const selectionSet = selectionSetOf(selections);
  collectUsed(selectionSet);
  source.directives?.forEach(collectUsed);
  const operation: OperationDefinitionNode = {
    ...source,
    operation: operationType,
    variableDefinitions:
      operationType === OperationTypeNode.MUTATION
        ? source.variableDefinitions
        : filterVariableDefinitions(source.variableDefinitions, usedVariables),
    selectionSet,
  };
  return {
    operation,
    fragments: usedFragments,
    document: { kind: Kind.DOCUMENT, definitions: [operation, ...Object.values(usedFragments)] },
  };
}

/** One document for each root field of a mutation, in document order. */
export function splitMutationRootFields(
  operation: OperationDefinitionNode,
  fragments: Fragments,
): QueryPlan['serialOperations'] {
  const byResponseKey = new Map<string, FieldNode[]>();
  for (const field of collectRootFieldNodesPreservingSkipInclude(
    operation.selectionSet,
    fragments,
  )) {
    const responseKey = responseKeyOf(field);
    const fields = byResponseKey.get(responseKey);
    if (fields != null) {
      fields.push(field);
    } else {
      byResponseKey.set(responseKey, [field]);
    }
  }
  if (byResponseKey.size < 2) {
    return undefined;
  }
  return [...byResponseKey].map(([responseKey, fields]) => ({
    responseKey,
    document: createOperationDocument(operation, operation.operation, fields, fragments).document,
  }));
}
