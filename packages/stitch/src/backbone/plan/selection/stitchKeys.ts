import { Kind, type FragmentDefinitionNode, type SelectionSetNode } from 'graphql';
import { isMarkedPlannerStitchKeyInject } from '../../stitchKeyAlias.js';
import type { QueryPlanBuildNode, StitchKeyInject } from '../../types.js';
import { stampFragments, type PlanCtx } from '../resolveTo/deps.js';

function compileInjects(
  selectionSet: SelectionSetNode,
  fragments: Record<string, FragmentDefinitionNode>,
  seen: Set<string>,
): StitchKeyInject[] {
  const out: StitchKeyInject[] = [];
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      out.push({
        responseKey: sel.alias?.value ?? sel.name.value,
        fieldName: sel.name.value,
        inject: isMarkedPlannerStitchKeyInject(sel),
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
  return out;
}

export function stampStitchKeyInjects(
  root: QueryPlanBuildNode,
  planCtx: PlanCtx,
): QueryPlanBuildNode {
  if (root.kind === 'Sequence' || root.kind === 'Parallel') {
    return { kind: root.kind, nodes: root.nodes.map(node => stampStitchKeyInjects(node, planCtx)) };
  }
  if (root.kind === 'ConditionNode') {
    return {
      ...root,
      ifClause: root.ifClause ? stampStitchKeyInjects(root.ifClause, planCtx) : undefined,
      elseClause: root.elseClause ? stampStitchKeyInjects(root.elseClause, planCtx) : undefined,
    };
  }
  if (root.kind === 'IslandNode' || root.kind === 'SubscriptionNode') {
    return root.continue
      ? { ...root, continue: stampStitchKeyInjects(root.continue, planCtx) }
      : root;
  }
  if (root.kind === 'FetchNode') {
    const selection = root.rootField?.selectionSet ?? root.selectionSet;
    const stamped: QueryPlanBuildNode = {
      ...root,
      stitchKeyInjects: selection
        ? compileInjects(selection, stampFragments(planCtx), new Set())
        : undefined,
      continue: root.continue ? stampStitchKeyInjects(root.continue, planCtx) : undefined,
    };
    return stamped;
  }
  if (root.kind === 'BatchFetchNode') {
    const stamped: QueryPlanBuildNode = {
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
