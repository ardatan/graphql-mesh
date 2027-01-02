import { Kind, type FragmentDefinitionNode, type SelectionSetNode } from 'graphql';
import {
  isMarkedPlannerStitchKeyInject,
  isScopedStitchKeyInject,
  mergeKeyResponseName,
} from '../../stitchKeyAlias.js';
import type { PlanDraftNode, StitchKeyInject } from '../../types.js';
import { stampFragments, type PlanCtx } from '../resolveTo/deps.js';

function hasInject(nodes: readonly StitchKeyInject[] | undefined): boolean {
  if (nodes == null || nodes.length === 0) {
    return false;
  }
  for (const node of nodes) {
    if (node.inject || hasInject(node.children)) {
      return true;
    }
  }
  return false;
}

/**
 * Keep only inject leaves and the fragment / field path that reaches them.
 * Execute then skips the walk when the plan left `stitchKeyInjects` unset.
 */
function pruneInjects(nodes: readonly StitchKeyInject[]): StitchKeyInject[] {
  const out: StitchKeyInject[] = [];
  for (const node of nodes) {
    const children = node.children?.length ? pruneInjects(node.children) : undefined;
    if (node.inject || (children != null && children.length > 0)) {
      out.push(children != null ? { ...node, children } : node);
    }
  }
  return out;
}

function compileInjects(
  selectionSet: SelectionSetNode,
  fragments: Record<string, FragmentDefinitionNode>,
  seen: Set<string>,
): StitchKeyInject[] | undefined {
  const out: StitchKeyInject[] = [];
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      out.push({
        responseKey: sel.alias?.value ?? sel.name.value,
        fieldName: mergeKeyResponseName(sel),
        inject: isMarkedPlannerStitchKeyInject(sel),
        scoped: isScopedStitchKeyInject(sel) || undefined,
        children: sel.selectionSet ? compileInjects(sel.selectionSet, fragments, seen) : undefined,
      });
      continue;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      out.push({
        responseKey: '',
        fieldName: '',
        inject: false,
        typeCondition: sel.typeCondition?.name.value,
        children: compileInjects(sel.selectionSet, fragments, seen),
      });
      continue;
    }
    const name = sel.name.value;
    if (seen.has(name)) {
      continue;
    }
    const fragment = fragments[name];
    if (fragment == null) {
      continue;
    }
    seen.add(name);
    out.push({
      responseKey: '',
      fieldName: '',
      inject: false,
      typeCondition: fragment.typeCondition.name.value,
      children: compileInjects(fragment.selectionSet, fragments, seen),
    });
  }
  if (!hasInject(out)) {
    return undefined;
  }
  return pruneInjects(out);
}

export function stampStitchKeyInjects(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  if (root.kind === 'Sequence' || root.kind === 'Parallel') {
    return { kind: root.kind, nodes: root.nodes.map(node => stampStitchKeyInjects(node, planCtx)) };
  }
  if (root.kind === 'Condition') {
    return {
      ...root,
      ifClause: root.ifClause ? stampStitchKeyInjects(root.ifClause, planCtx) : undefined,
      elseClause: root.elseClause ? stampStitchKeyInjects(root.elseClause, planCtx) : undefined,
    };
  }
  if (root.kind === 'Island' || root.kind === 'Subscription') {
    return root.continue
      ? { ...root, continue: stampStitchKeyInjects(root.continue, planCtx) }
      : root;
  }
  if (root.kind === 'Fetch') {
    const selection = root.rootField?.selectionSet ?? root.selectionSet;
    const fragments = stampFragments(planCtx);
    const stamped: PlanDraftNode = {
      ...root,
      stitchKeyInjects: selection ? compileInjects(selection, fragments, new Set()) : undefined,
      rootFieldKeyInjects: root.rootFields?.map(field =>
        field.selectionSet ? compileInjects(field.selectionSet, fragments, new Set()) : undefined,
      ),
      continue: root.continue ? stampStitchKeyInjects(root.continue, planCtx) : undefined,
    };
    return stamped;
  }
  if (root.kind === 'BatchFetch') {
    const stamped: PlanDraftNode = {
      ...root,
      aliases: root.aliases.map(alias => ({
        ...alias,
        stitchKeyInjects: compileInjects(alias.selectionSet, stampFragments(planCtx), new Set()),
      })),
      continue: root.continue ? stampStitchKeyInjects(root.continue, planCtx) : undefined,
    };
    return stamped;
  }
  return root;
}
