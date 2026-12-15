import {
  Kind,
  OperationTypeNode,
  visit,
  type DocumentNode,
  type FragmentDefinitionNode,
  type OperationDefinitionNode,
} from 'graphql';
import { EMPTY_ARRAY, type PlanDraftNode } from '../../types.js';
import { stampFragments, stampOperation, type PlanCtx } from '../resolveTo/deps.js';
import { collectUsedVariableNames } from '../selection/usedVariables.js';

function stampIslandDocument(
  node: Extract<PlanDraftNode, { kind: 'Island' }>,
  planCtx: PlanCtx,
): Extract<PlanDraftNode, { kind: 'Island' }> {
  const fieldName = node.fieldNode.name.value;
  if (fieldName !== '__schema' && fieldName !== '__type') {
    return node;
  }
  const usedVars = collectUsedVariableNames(node.fieldNode);
  const usedFragments = new Set<string>();
  const visitedFragments = new Set<string>();
  const collectFragmentClosure = (spreadName: string) => {
    if (visitedFragments.has(spreadName)) {
      return;
    }
    visitedFragments.add(spreadName);
    const frag = stampFragments(planCtx)[spreadName];
    if (!frag) {
      return;
    }
    usedFragments.add(spreadName);
    visit(frag, {
      Variable(v) {
        usedVars.add(v.name.value);
      },
      FragmentSpread(spread) {
        collectFragmentClosure(spread.name.value);
      },
    });
  };
  visit(node.fieldNode, {
    FragmentSpread(spread) {
      collectFragmentClosure(spread.name.value);
    },
  });
  const variableDefinitions = (stampOperation(planCtx).variableDefinitions ?? []).filter(def =>
    usedVars.has(def.variable.name.value),
  );
  const fragmentDefs = [...usedFragments]
    .map(name => stampFragments(planCtx)[name])
    .filter((fragment): fragment is FragmentDefinitionNode => fragment != null);
  const document: DocumentNode = {
    kind: Kind.DOCUMENT,
    definitions: [
      {
        kind: Kind.OPERATION_DEFINITION,
        operation: OperationTypeNode.QUERY,
        ...(variableDefinitions.length ? { variableDefinitions } : {}),
        selectionSet: {
          kind: Kind.SELECTION_SET,
          selections: [node.fieldNode],
        },
      },
      ...fragmentDefs,
    ],
  };
  return {
    ...node,
    document,
    variableNames:
      usedVars.size === 0 ? (EMPTY_ARRAY as unknown as string[]) : [...usedVars],
  };
}

export function stampIslandIntrospectionDocuments(
  root: PlanDraftNode,
  planCtx: PlanCtx,
): PlanDraftNode {
  if (root.kind === 'Sequence' || root.kind === 'Parallel') {
    return {
      kind: root.kind,
      nodes: root.nodes.map(node => stampIslandIntrospectionDocuments(node, planCtx)),
    };
  }
  if (root.kind === 'Condition') {
    return {
      ...root,
      ifClause: root.ifClause
        ? stampIslandIntrospectionDocuments(root.ifClause, planCtx)
        : undefined,
      elseClause: root.elseClause
        ? stampIslandIntrospectionDocuments(root.elseClause, planCtx)
        : undefined,
    };
  }
  if (root.kind === 'Island') {
    const stamped = stampIslandDocument(root, planCtx);
    return stamped.continue
      ? { ...stamped, continue: stampIslandIntrospectionDocuments(stamped.continue, planCtx) }
      : stamped;
  }
  if (root.kind === 'Subscription' || root.kind === 'Fetch' || root.kind === 'BatchFetch') {
    return root.continue
      ? { ...root, continue: stampIslandIntrospectionDocuments(root.continue, planCtx) }
      : root;
  }
  return root;
}

export type IslandOperation = OperationDefinitionNode;
