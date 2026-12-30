import { Kind, type SelectionSetNode } from 'graphql';
import type { PlanDraftNode, StitchLeafKeyNode } from '../../types.js';
import { gateFromDirectives } from '../projection/gates.js';
import type { PlanCtx } from '../resolveTo/deps.js';

export function compileLeafKeySelection(selectionSet: SelectionSetNode): StitchLeafKeyNode[] {
  const nodes: StitchLeafKeyNode[] = [];
  for (const sel of selectionSet.selections) {
    const gate = sel.directives?.length ? gateFromDirectives(sel.directives) : undefined;
    if (gate === 'omit') {
      continue;
    }
    let node: StitchLeafKeyNode;
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value === '__typename') {
        continue;
      }
      node = { key: sel.alias?.value ?? sel.name.value };
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      node = {
        typeCondition: sel.typeCondition?.name.value,
        children: compileLeafKeySelection(sel.selectionSet),
      };
    } else {
      continue;
    }
    if (gate) {
      node.gate = gate;
    }
    nodes.push(node);
  }
  return nodes;
}

export function stampLeafKeySelections(root: PlanDraftNode, _planCtx?: PlanCtx): PlanDraftNode {
  if (root.kind === 'Sequence' || root.kind === 'Parallel') {
    return { kind: root.kind, nodes: root.nodes.map(node => stampLeafKeySelections(node)) };
  }
  if (root.kind === 'Condition') {
    return {
      ...root,
      ifClause: root.ifClause ? stampLeafKeySelections(root.ifClause) : undefined,
      elseClause: root.elseClause ? stampLeafKeySelections(root.elseClause) : undefined,
    };
  }
  if (root.kind === 'Island' || root.kind === 'Subscription') {
    return root.continue ? { ...root, continue: stampLeafKeySelections(root.continue) } : root;
  }
  if (root.kind === 'Fetch') {
    const stamped: PlanDraftNode = {
      ...root,
      leafKeySelection: compileLeafKeySelection(root.selectionSet),
      rootLeafKeySelection: root.rootField?.selectionSet
        ? compileLeafKeySelection(root.rootField.selectionSet)
        : root.rootLeafKeySelection,
      continue: root.continue ? stampLeafKeySelections(root.continue) : undefined,
    };
    return stamped;
  }
  if (root.kind === 'BatchFetch') {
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
