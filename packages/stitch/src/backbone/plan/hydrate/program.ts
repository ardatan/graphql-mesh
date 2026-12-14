import { Kind, type FieldNode, type FragmentDefinitionNode, type SelectionNode } from 'graphql';
import type { StitchHydrateSelection, StitchPlanNode, StitchRunIf } from '../../types.js';
import { skipIncludeGateFromDirectives } from '../local/hopMetaMore.js';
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

export function compileHydrateProgram(
  selections: readonly SelectionNode[],
  fragments: Record<string, FragmentDefinitionNode>,
): StitchHydrateSelection[] {
  return compileSelections(selections, fragments, new Set());
}

export function stampHydratePrograms(root: StitchPlanNode, planCtx: PlanCtx): StitchPlanNode {
  if (root.kind === 'Sequence' || root.kind === 'Parallel') {
    return { kind: root.kind, nodes: root.nodes.map(node => stampHydratePrograms(node, planCtx)) };
  }
  if (root.kind === 'Condition') {
    return {
      ...root,
      ifClause: root.ifClause ? stampHydratePrograms(root.ifClause, planCtx) : undefined,
      elseClause: root.elseClause ? stampHydratePrograms(root.elseClause, planCtx) : undefined,
    };
  }
  if (root.kind === 'Subscription') {
    const deps: Record<string, Record<string, StitchHydrateSelection[]>> = {};
    const table = root.fieldNodesByField ?? planCtx.stitchingInfo.fieldNodesByField;
    if (table != null) {
      for (const [typeName, byField] of Object.entries(table)) {
        deps[typeName] = {};
        for (const [fieldName, fieldNodes] of Object.entries(byField)) {
          deps[typeName]![fieldName] = compileHydrateProgram(
            fieldNodes,
            planCtx.executeFragments ?? planCtx.fragments,
          );
        }
      }
    }
    return {
      ...root,
      hydrateProgram: compileHydrateProgram(
        root.fieldNode.selectionSet?.selections ?? [],
        planCtx.executeFragments ?? planCtx.fragments,
      ),
      hydrateDepPrograms: deps,
      continue: root.continue ? stampHydratePrograms(root.continue, planCtx) : undefined,
    };
  }
  if (root.kind === 'Island' || root.kind === 'Fetch' || root.kind === 'BatchFetch') {
    return root.continue
      ? { ...root, continue: stampHydratePrograms(root.continue, planCtx) }
      : root;
  }
  return root;
}
