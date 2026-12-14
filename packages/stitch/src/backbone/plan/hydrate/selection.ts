import { Kind, type FieldNode, type FragmentDefinitionNode, type SelectionNode } from 'graphql';
import type { QueryPlanBuildNode, StitchHydrateSelection, StitchRunIf } from '../../types.js';
import { skipIncludeGateFromDirectives } from '../local/nodeMetaMore.js';
import type { PlanCtx } from '../resolveTo/deps.js';

function gateFrom(directives: FieldNode['directives']): StitchRunIf | undefined {
  const gate = skipIncludeGateFromDirectives(directives);
  if ('omit' in gate) {
    return [[{ variable: '__stitch_omit', equals: true }]];
  }
  return gate.clauses.length ? [gate.clauses] : undefined;
}

function compileSelections(
  selections: readonly SelectionNode[],
  fragments: Record<string, FragmentDefinitionNode>,
  seen: Set<string>,
): StitchHydrateSelection[] {
  const out: StitchHydrateSelection[] = [];
  for (const selection of selections) {
    const gate = gateFrom(selection.directives);
    if (selection.kind === Kind.FIELD) {
      out.push({
        kind: 'field',
        gate,
        fieldName: selection.name.value,
        responseKey: selection.alias?.value ?? selection.name.value,
        composite: selection.selectionSet != null,
        children: selection.selectionSet
          ? compileSelections(selection.selectionSet.selections, fragments, seen)
          : undefined,
      });
      continue;
    }
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      out.push({
        kind: 'fragment',
        gate,
        typeCondition: selection.typeCondition?.name.value,
        children: compileSelections(selection.selectionSet.selections, fragments, seen),
      });
      continue;
    }
    if (seen.has(selection.name.value)) {
      continue;
    }
    const fragment = fragments[selection.name.value];
    if (fragment == null) {
      continue;
    }
    seen.add(selection.name.value);
    out.push({
      kind: 'fragment',
      gate,
      fragName: selection.name.value,
      typeCondition: fragment.typeCondition.name.value,
      children: compileSelections(fragment.selectionSet.selections, fragments, new Set(seen)),
    });
  }
  return out;
}

export function compileHydrateSelection(
  selections: readonly SelectionNode[],
  fragments: Record<string, FragmentDefinitionNode>,
): StitchHydrateSelection[] {
  return compileSelections(selections, fragments, new Set());
}

export function stampHydrateSelections(
  root: QueryPlanBuildNode,
  planCtx: PlanCtx,
): QueryPlanBuildNode {
  if (root.kind === 'Sequence' || root.kind === 'Parallel') {
    return {
      kind: root.kind,
      nodes: root.nodes.map(node => stampHydrateSelections(node, planCtx)),
    };
  }
  if (root.kind === 'ConditionNode') {
    return {
      ...root,
      ifClause: root.ifClause ? stampHydrateSelections(root.ifClause, planCtx) : undefined,
      elseClause: root.elseClause ? stampHydrateSelections(root.elseClause, planCtx) : undefined,
    };
  }
  if (root.kind === 'SubscriptionNode') {
    const deps: Record<string, Record<string, StitchHydrateSelection[]>> = {};
    const table = root.fieldNodesByField ?? planCtx.stitchingInfo.fieldNodesByField;
    if (table != null) {
      for (const [typeName, byField] of Object.entries(table)) {
        deps[typeName] = {};
        for (const [fieldName, fieldNodes] of Object.entries(byField)) {
          deps[typeName]![fieldName] = compileHydrateSelection(
            fieldNodes,
            planCtx.executeFragments ?? planCtx.fragments,
          );
        }
      }
    }
    return {
      ...root,
      hydrateSelection: compileHydrateSelection(
        root.fieldNode.selectionSet?.selections ?? [],
        planCtx.executeFragments ?? planCtx.fragments,
      ),
      hydrateDepSelections: deps,
      continue: root.continue ? stampHydrateSelections(root.continue, planCtx) : undefined,
    };
  }
  if (root.kind === 'IslandNode' || root.kind === 'FetchNode' || root.kind === 'BatchFetchNode') {
    return root.continue
      ? { ...root, continue: stampHydrateSelections(root.continue, planCtx) }
      : root;
  }
  return root;
}
