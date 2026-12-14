import { Kind, type SelectionSetNode } from 'graphql';
import type { QueryPlanBuildNode, StitchLeafKeyNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';

export function compileLeafKeySelection(selectionSet: SelectionSetNode): StitchLeafKeyNode[] {
  const nodes: StitchLeafKeyNode[] = [];
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value !== '__typename') {
        nodes.push({ key: sel.alias?.value ?? sel.name.value });
      }
      continue;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      nodes.push({
        typeCondition: sel.typeCondition?.name.value,
        children: compileLeafKeySelection(sel.selectionSet),
      });
    }
  }
  return nodes;
}

export function stampLeafKeySelections(
  root: QueryPlanBuildNode,
  _planCtx?: PlanCtx,
): QueryPlanBuildNode {
  if (root.kind === 'Sequence' || root.kind === 'Parallel') {
    return { kind: root.kind, nodes: root.nodes.map(node => stampLeafKeySelections(node)) };
  }
  if (root.kind === 'ConditionNode') {
    return {
      ...root,
      ifClause: root.ifClause ? stampLeafKeySelections(root.ifClause) : undefined,
      elseClause: root.elseClause ? stampLeafKeySelections(root.elseClause) : undefined,
    };
  }
  if (root.kind === 'IslandNode' || root.kind === 'SubscriptionNode') {
    return root.continue ? { ...root, continue: stampLeafKeySelections(root.continue) } : root;
  }
  if (root.kind === 'FetchNode') {
    const stamped: QueryPlanBuildNode = {
      ...root,
      leafKeySelection: compileLeafKeySelection(root.selectionSet),
      rootLeafKeySelection: root.rootField?.selectionSet
        ? compileLeafKeySelection(root.rootField.selectionSet)
        : root.rootLeafKeySelection,
      continue: root.continue ? stampLeafKeySelections(root.continue) : undefined,
    };
    return stamped;
  }
  if (root.kind === 'BatchFetchNode') {
    return {
      ...root,
      aliases: root.aliases.map(alias => ({
        ...alias,
        leafKeySelection: compileLeafKeySelection(alias.selectionSet),
      })),
      continue: root.continue ? stampLeafKeySelections(root.continue) : undefined,
    };
  }
  return root;
}
