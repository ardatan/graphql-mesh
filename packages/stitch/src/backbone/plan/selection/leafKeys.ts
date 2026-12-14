import { Kind, type SelectionSetNode } from 'graphql';
import type { StitchLeafKeyNode, StitchPlanNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';

export function compileLeafKeyProgram(selectionSet: SelectionSetNode): StitchLeafKeyNode[] {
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
        children: compileLeafKeyProgram(sel.selectionSet),
      });
    }
  }
  return nodes;
}

export function stampLeafKeyPrograms(root: StitchPlanNode, _planCtx?: PlanCtx): StitchPlanNode {
  if (root.kind === 'Sequence' || root.kind === 'Parallel') {
    return { kind: root.kind, nodes: root.nodes.map(node => stampLeafKeyPrograms(node)) };
  }
  if (root.kind === 'Condition') {
    return {
      ...root,
      ifClause: root.ifClause ? stampLeafKeyPrograms(root.ifClause) : undefined,
      elseClause: root.elseClause ? stampLeafKeyPrograms(root.elseClause) : undefined,
    };
  }
  if (root.kind === 'Island' || root.kind === 'Subscription') {
    return root.continue ? { ...root, continue: stampLeafKeyPrograms(root.continue) } : root;
  }
  if (root.kind === 'Fetch') {
    const stamped: StitchPlanNode = {
      ...root,
      leafKeyProgram: compileLeafKeyProgram(root.selectionSet),
      rootLeafKeyProgram: root.rootField?.selectionSet
        ? compileLeafKeyProgram(root.rootField.selectionSet)
        : root.rootLeafKeyProgram,
      continue: root.continue ? stampLeafKeyPrograms(root.continue) : undefined,
    };
    return stamped;
  }
  if (root.kind === 'BatchFetch') {
    return {
      ...root,
      aliases: root.aliases.map(alias => ({
        ...alias,
        leafKeyProgram: compileLeafKeyProgram(alias.selectionSet),
      })),
      continue: root.continue ? stampLeafKeyPrograms(root.continue) : undefined,
    };
  }
  return root;
}
