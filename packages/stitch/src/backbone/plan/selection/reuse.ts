import { Kind, type SelectionSetNode } from 'graphql';
import type { StitchPlanNode, StitchReuseNode, StitchReuseProgram } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';

function compileNodes(selectionSet: SelectionSetNode): StitchReuseNode[] {
  const nodes: StitchReuseNode[] = [];
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value === '__typename') {
        nodes.push({ kind: 'typename' });
        continue;
      }
      nodes.push({
        kind: 'field',
        key: sel.alias?.value ?? sel.name.value,
        args: (sel.arguments?.length ?? 0) > 0,
        children: sel.selectionSet ? compileNodes(sel.selectionSet) : undefined,
      });
      continue;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      nodes.push({
        kind: 'fragment',
        typeCondition: sel.typeCondition?.name.value,
        children: compileNodes(sel.selectionSet),
      });
      continue;
    }
    nodes.push({ kind: 'other' });
  }
  return nodes;
}

function hasArguments(nodes: readonly StitchReuseNode[]): boolean {
  for (const node of nodes) {
    if (node.kind === 'field') {
      if (node.args || (node.children != null && hasArguments(node.children))) {
        return true;
      }
    } else if (node.kind === 'fragment' && hasArguments(node.children)) {
      return true;
    }
  }
  return false;
}

export function compileReuseProgram(selectionSet: SelectionSetNode): StitchReuseProgram {
  let leafOnly = true;
  const topKeys: string[] = [];
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value === '__typename') {
        continue;
      }
      topKeys.push(sel.alias?.value ?? sel.name.value);
      if (sel.selectionSet) {
        leafOnly = false;
      }
    } else {
      leafOnly = false;
    }
  }
  const nodes = compileNodes(selectionSet);
  return {
    leafOnly,
    topKeys,
    hasArguments: hasArguments(nodes),
    nodes,
  };
}

function leafNames(selectionSet: SelectionSetNode): string[] {
  const names: string[] = [];
  const walk = (selections: SelectionSetNode['selections']): void => {
    for (const sel of selections) {
      if (sel.kind === Kind.FIELD) {
        if (sel.name.value !== '__typename' && !sel.selectionSet) {
          names.push(sel.name.value);
        }
      } else if (sel.kind === Kind.INLINE_FRAGMENT) {
        walk(sel.selectionSet.selections);
      }
    }
  };
  walk(selectionSet.selections);
  return names;
}

export function stampReusePrograms(root: StitchPlanNode, _planCtx?: PlanCtx): StitchPlanNode {
  if (root.kind === 'Sequence' || root.kind === 'Parallel') {
    return { kind: root.kind, nodes: root.nodes.map(node => stampReusePrograms(node)) };
  }
  if (root.kind === 'Condition') {
    return {
      ...root,
      ifClause: root.ifClause ? stampReusePrograms(root.ifClause) : undefined,
      elseClause: root.elseClause ? stampReusePrograms(root.elseClause) : undefined,
    };
  }
  if (root.kind === 'Island' || root.kind === 'Subscription') {
    return root.continue ? { ...root, continue: stampReusePrograms(root.continue) } : root;
  }
  if (root.kind === 'Fetch') {
    const stamped: StitchPlanNode = {
      ...root,
      reuseProgram: compileReuseProgram(root.selectionSet),
      nullEntityLeafNames: leafNames(root.selectionSet),
      continue: root.continue ? stampReusePrograms(root.continue) : undefined,
    };
    return stamped;
  }
  if (root.kind === 'BatchFetch') {
    return {
      ...root,
      aliases: root.aliases.map(alias => ({
        ...alias,
        reuseProgram: compileReuseProgram(alias.selectionSet),
        nullEntityLeafNames: leafNames(alias.selectionSet),
      })),
      continue: root.continue ? stampReusePrograms(root.continue) : undefined,
    };
  }
  return root;
}
