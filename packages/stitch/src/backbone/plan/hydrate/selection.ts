import { Kind, type FieldNode, type FragmentDefinitionNode, type SelectionNode } from 'graphql';
import type { PlanDraftNode, StitchHydrateSelection, StitchRunIf } from '../../types.js';
import { skipIncludeGateFromDirectives } from '../local/nodeMetaMore.js';
import type { PlanCtx } from '../resolveTo/deps.js';

function gateFrom(directives: FieldNode['directives']): StitchRunIf | 'omit' | undefined {
  const gate = skipIncludeGateFromDirectives(directives);
  if ('omit' in gate) {
    return 'omit';
  }
  return gate.clauses.length ? [gate.clauses] : undefined;
}

/**
 * Compile hydrate selections. Fragment spreads use a cycle stack only so a
 * second gated spread of the same fragment name stays in the tree. Named
 * fragment bodies are compiled once and shared across spread wrappers (each
 * spread keeps its own gate). Literal `@skip(if: true)` / `@include(if: false)`
 * selections are dropped here instead of stamping a synthetic `__stitch_omit`
 * variable.
 */
function compileSelections(
  selections: readonly SelectionNode[],
  fragments: Record<string, FragmentDefinitionNode>,
  stack: Set<string>,
  bodyCache: Map<string, StitchHydrateSelection[]>,
): StitchHydrateSelection[] {
  const out: StitchHydrateSelection[] = [];
  for (const selection of selections) {
    const gateOrOmit = gateFrom(selection.directives);
    if (gateOrOmit === 'omit') {
      continue;
    }
    const gate = gateOrOmit;
    if (selection.kind === Kind.FIELD) {
      out.push({
        kind: 'field',
        gate,
        fieldName: selection.name.value,
        responseKey: selection.alias?.value ?? selection.name.value,
        composite: selection.selectionSet != null,
        arguments: selection.arguments,
        children: selection.selectionSet
          ? compileSelections(selection.selectionSet.selections, fragments, stack, bodyCache)
          : undefined,
      });
      continue;
    }
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      out.push({
        kind: 'fragment',
        gate,
        typeCondition: selection.typeCondition?.name.value,
        children: compileSelections(selection.selectionSet.selections, fragments, stack, bodyCache),
      });
      continue;
    }
    const fragName = selection.name.value;
    if (stack.has(fragName)) {
      continue;
    }
    const fragment = fragments[fragName];
    if (fragment == null) {
      continue;
    }
    let children = bodyCache.get(fragName);
    if (children == null) {
      // Compile once per fragment name. Spec forbids circular spreads; the
      // stack still guards self-recursion. Placeholder lets a circular peer
      // reuse the same array while this body finishes.
      children = [];
      bodyCache.set(fragName, children);
      const compiled = compileSelections(
        fragment.selectionSet.selections,
        fragments,
        new Set([fragName]),
        bodyCache,
      );
      children.push(...compiled);
    }
    out.push({
      kind: 'fragment',
      gate,
      fragName,
      typeCondition: fragment.typeCondition.name.value,
      children,
    });
  }
  return out;
}

export function compileHydrateSelection(
  selections: readonly SelectionNode[],
  fragments: Record<string, FragmentDefinitionNode>,
): StitchHydrateSelection[] {
  return compileSelections(selections, fragments, new Set(), new Map());
}

export function stampHydrateSelections(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  if (root.kind === 'Sequence' || root.kind === 'Parallel') {
    return {
      kind: root.kind,
      nodes: root.nodes.map(node => stampHydrateSelections(node, planCtx)),
    };
  }
  if (root.kind === 'Condition') {
    return {
      ...root,
      ifClause: root.ifClause ? stampHydrateSelections(root.ifClause, planCtx) : undefined,
      elseClause: root.elseClause ? stampHydrateSelections(root.elseClause, planCtx) : undefined,
    };
  }
  if (root.kind === 'Subscription') {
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
  if (root.kind === 'Island' || root.kind === 'Fetch' || root.kind === 'BatchFetch') {
    return root.continue
      ? { ...root, continue: stampHydrateSelections(root.continue, planCtx) }
      : root;
  }
  return root;
}
