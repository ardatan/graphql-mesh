import { Kind, type FragmentDefinitionNode, type SelectionSetNode } from 'graphql';
import { isMarkedPlannerStitchTypenameInject } from '../../execute/runtimeTypename.js';
import type { PlanDraftNode, StitchTypenameInject } from '../../types.js';
import { stampFragments, type PlanCtx } from '../resolveTo/deps.js';

/**
 * True when any planner-marked `__stitch_typename` appears under `selectionSet`.
 * Used to skip plan cloning when the operation never needed private typename
 * metadata (the sticky / common path).
 */
function selectionHasMarkedTypename(
  selectionSet: SelectionSetNode,
  fragments: Record<string, FragmentDefinitionNode>,
  seen: Set<string>,
): boolean {
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      if (isMarkedPlannerStitchTypenameInject(sel)) {
        return true;
      }
      if (
        sel.selectionSet != null &&
        selectionHasMarkedTypename(sel.selectionSet, fragments, seen)
      ) {
        return true;
      }
      continue;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      if (selectionHasMarkedTypename(sel.selectionSet, fragments, seen)) {
        return true;
      }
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
    if (selectionHasMarkedTypename(fragment.selectionSet, fragments, seen)) {
      return true;
    }
  }
  return false;
}

function planHasMarkedTypename(
  root: PlanDraftNode,
  fragments: Record<string, FragmentDefinitionNode>,
): boolean {
  if (root.kind === 'Sequence' || root.kind === 'Parallel') {
    for (const node of root.nodes) {
      if (planHasMarkedTypename(node, fragments)) {
        return true;
      }
    }
    return false;
  }
  if (root.kind === 'Condition') {
    return (
      (root.ifClause != null && planHasMarkedTypename(root.ifClause, fragments)) ||
      (root.elseClause != null && planHasMarkedTypename(root.elseClause, fragments))
    );
  }
  if (root.kind === 'Island' || root.kind === 'Subscription') {
    return root.continue != null && planHasMarkedTypename(root.continue, fragments);
  }
  if (root.kind === 'Fetch') {
    const selections = root.rootFields?.length
      ? root.rootFields.map(field => field.selectionSet)
      : [root.rootField?.selectionSet ?? root.selectionSet];
    if (
      selections.some(
        selection =>
          selection != null && selectionHasMarkedTypename(selection, fragments, new Set()),
      )
    ) {
      return true;
    }
    return root.continue != null && planHasMarkedTypename(root.continue, fragments);
  }
  if (root.kind === 'BatchFetch') {
    for (const alias of root.aliases) {
      if (selectionHasMarkedTypename(alias.selectionSet, fragments, new Set())) {
        return true;
      }
    }
    return root.continue != null && planHasMarkedTypename(root.continue, fragments);
  }
  return false;
}

/**
 * Compile only inject leaves and the fragment / field path that reaches them.
 * Returns undefined when the selection has no planner-marked typename injects.
 */
function compileInjects(
  selectionSet: SelectionSetNode,
  fragments: Record<string, FragmentDefinitionNode>,
  seen: Set<string>,
): StitchTypenameInject[] | undefined {
  let out: StitchTypenameInject[] | undefined;
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      const inject = isMarkedPlannerStitchTypenameInject(sel);
      const children = sel.selectionSet
        ? compileInjects(sel.selectionSet, fragments, seen)
        : undefined;
      if (inject || children != null) {
        (out ??= []).push({
          responseKey: sel.alias?.value ?? sel.name.value,
          fieldName: sel.name.value,
          inject,
          children,
        });
      }
      continue;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      const children = compileInjects(sel.selectionSet, fragments, seen);
      if (children != null) {
        (out ??= []).push({
          responseKey: '',
          fieldName: '',
          inject: false,
          typeCondition: sel.typeCondition?.name.value,
          children,
        });
      }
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
    const children = compileInjects(fragment.selectionSet, fragments, seen);
    if (children != null) {
      (out ??= []).push({
        responseKey: '',
        fieldName: '',
        inject: false,
        typeCondition: fragment.typeCondition.name.value,
        children,
      });
    }
  }
  return out;
}

function stampTypenameInjectsInner(
  root: PlanDraftNode,
  fragments: Record<string, FragmentDefinitionNode>,
): PlanDraftNode {
  if (root.kind === 'Sequence' || root.kind === 'Parallel') {
    return {
      kind: root.kind,
      nodes: root.nodes.map(node => stampTypenameInjectsInner(node, fragments)),
    };
  }
  if (root.kind === 'Condition') {
    return {
      ...root,
      ifClause: root.ifClause ? stampTypenameInjectsInner(root.ifClause, fragments) : undefined,
      elseClause: root.elseClause
        ? stampTypenameInjectsInner(root.elseClause, fragments)
        : undefined,
    };
  }
  if (root.kind === 'Island' || root.kind === 'Subscription') {
    return root.continue
      ? { ...root, continue: stampTypenameInjectsInner(root.continue, fragments) }
      : root;
  }
  if (root.kind === 'Fetch') {
    const selection = root.rootField?.selectionSet ?? root.selectionSet;
    return {
      ...root,
      stitchTypenameInjects: selection
        ? compileInjects(selection, fragments, new Set())
        : undefined,
      rootFieldTypenameInjects: root.rootFields?.map(field =>
        field.selectionSet ? compileInjects(field.selectionSet, fragments, new Set()) : undefined,
      ),
      continue: root.continue ? stampTypenameInjectsInner(root.continue, fragments) : undefined,
    };
  }
  if (root.kind === 'BatchFetch') {
    return {
      ...root,
      aliases: root.aliases.map(alias => ({
        ...alias,
        stitchTypenameInjects: compileInjects(alias.selectionSet, fragments, new Set()),
      })),
      continue: root.continue ? stampTypenameInjectsInner(root.continue, fragments) : undefined,
    };
  }
  return root;
}

/**
 * Attach plan-compiled typename inject trees for execute (no AST at runtime).
 * Identity-returns the plan when no planner-marked private typename exists so
 * common queries pay no clone / compile tax.
 */
export function stampStitchTypenameInjects(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  const fragments = stampFragments(planCtx);
  if (!planHasMarkedTypename(root, fragments)) {
    return root;
  }
  return stampTypenameInjectsInner(root, fragments);
}
