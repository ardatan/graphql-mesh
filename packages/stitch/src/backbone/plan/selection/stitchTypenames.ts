import { Kind, type FragmentDefinitionNode, type SelectionSetNode } from 'graphql';
import { isMarkedPlannerStitchTypenameInject } from '../../execute/runtimeTypename.js';
import type { PlanDraftNode, StitchTypenameInject } from '../../types.js';
import { stampFragments, type PlanCtx } from '../resolveTo/deps.js';

function hasInject(nodes: readonly StitchTypenameInject[] | undefined): boolean {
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
 * Execute skips the walk when the plan left `stitchTypenameInjects` unset.
 */
function pruneInjects(nodes: readonly StitchTypenameInject[]): StitchTypenameInject[] {
  const out: StitchTypenameInject[] = [];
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
): StitchTypenameInject[] | undefined {
  const out: StitchTypenameInject[] = [];
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      out.push({
        responseKey: sel.alias?.value ?? sel.name.value,
        fieldName: sel.name.value,
        inject: isMarkedPlannerStitchTypenameInject(sel),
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

/** Attach plan-compiled typename inject trees for execute (no AST at runtime). */
export function stampStitchTypenameInjects(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  if (root.kind === 'Sequence' || root.kind === 'Parallel') {
    return {
      kind: root.kind,
      nodes: root.nodes.map(node => stampStitchTypenameInjects(node, planCtx)),
    };
  }
  if (root.kind === 'Condition') {
    return {
      ...root,
      ifClause: root.ifClause ? stampStitchTypenameInjects(root.ifClause, planCtx) : undefined,
      elseClause: root.elseClause
        ? stampStitchTypenameInjects(root.elseClause, planCtx)
        : undefined,
    };
  }
  if (root.kind === 'Island' || root.kind === 'Subscription') {
    return root.continue
      ? { ...root, continue: stampStitchTypenameInjects(root.continue, planCtx) }
      : root;
  }
  if (root.kind === 'Fetch') {
    const selection = root.rootField?.selectionSet ?? root.selectionSet;
    return {
      ...root,
      stitchTypenameInjects: selection
        ? compileInjects(selection, stampFragments(planCtx), new Set())
        : undefined,
      continue: root.continue ? stampStitchTypenameInjects(root.continue, planCtx) : undefined,
    };
  }
  if (root.kind === 'BatchFetch') {
    return {
      ...root,
      aliases: root.aliases.map(alias => ({
        ...alias,
        stitchTypenameInjects: compileInjects(
          alias.selectionSet,
          stampFragments(planCtx),
          new Set(),
        ),
      })),
      continue: root.continue ? stampStitchTypenameInjects(root.continue, planCtx) : undefined,
    };
  }
  return root;
}
