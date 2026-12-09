import {
  isInterfaceType,
  Kind,
  type FragmentDefinitionNode,
  type InlineFragmentNode,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import type { StitchRunIf } from '../../types.js';
import { buildChildPlans } from './buildChildren.js';
import type { ProjectionBuildCtx } from './buildCtx.js';
import { andGates, asSelGate, gateFromDirectives } from './gates.js';
import { buildFieldTypeMeta, isCompositeTypeKind } from './typeMeta.js';
import type { ProjectionObjectPlan, ProjectionSel } from './types.js';

/**
 * Selection walk for `@interfaceObject` / typeless abstracts: keep interface
 * fields and concrete-typed arms for runtime `__typename` checks.
 */
export function buildAbstractProjectionPlan(
  ctx: ProjectionBuildCtx,
  abstractTypeName: string,
  selectionSet: SelectionSetNode,
  cacheKeyExtra = '',
): ProjectionObjectPlan {
  const cacheKey = `abstract:${abstractTypeName}::${cacheKeyExtra}`;
  const cached = ctx.objectPlanCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  const plan: ProjectionObjectPlan = {
    typeName: abstractTypeName,
    selections: buildAbstractSelections(ctx, abstractTypeName, selectionSet.selections, undefined),
  };
  ctx.objectPlanCache.set(cacheKey, plan);
  return plan;
}

function buildAbstractSelections(
  ctx: ProjectionBuildCtx,
  abstractTypeName: string,
  selections: readonly SelectionNode[],
  inheritedGate: StitchRunIf | 'omit' | undefined,
): ProjectionSel[] {
  const abstractType = ctx.schema.getType(abstractTypeName);
  const abstractFields =
    abstractType != null && isInterfaceType(abstractType) ? abstractType.getFields() : {};
  const out: ProjectionSel[] = [];

  for (const selection of selections) {
    const ownGate = gateFromDirectives(selection.directives);
    const gate = andGates(inheritedGate, ownGate);
    if (gate === 'omit') {
      continue;
    }
    if (selection.kind === Kind.FIELD) {
      out.push(buildAbstractField(ctx, abstractType, abstractFields, selection, gate));
      continue;
    }
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      out.push(buildAbstractFragment(ctx, abstractTypeName, selection, gate, undefined));
      continue;
    }
    if (selection.kind === Kind.FRAGMENT_SPREAD) {
      const fragment = ctx.fragments[selection.name.value];
      if (!fragment) {
        continue;
      }
      out.push(buildAbstractFragment(ctx, abstractTypeName, fragment, gate, selection.name.value));
    }
  }
  return out;
}

function buildAbstractField(
  ctx: ProjectionBuildCtx,
  abstractType: ReturnType<ProjectionBuildCtx['schema']['getType']>,
  abstractFields: Record<string, any>,
  selection: Extract<SelectionNode, { kind: 'Field' }>,
  gate: StitchRunIf | 'omit' | undefined,
): ProjectionSel {
  const fieldName = selection.name.value;
  const responseKey = selection.alias?.value ?? fieldName;
  const field = fieldName === '__typename' ? null : abstractFields[fieldName];
  const meta =
    fieldName === '__typename'
      ? {
          namedTypeName: 'String',
          typeKind: 'leaf' as const,
          isNonNull: true,
          listItemNullable: [] as const,
          fieldConfig: null,
        }
      : buildFieldTypeMeta(ctx.schema, field);
  if (abstractType != null) {
    meta.abstractType = abstractType;
  }
  const sel: Extract<ProjectionSel, { kind: 'field' }> = {
    kind: 'field',
    gate: asSelGate(gate),
    responseKey,
    fieldName,
    fieldNode: selection,
    meta,
  };
  if (selection.selectionSet && isCompositeTypeKind(meta.typeKind)) {
    const childPlans = buildChildPlans(ctx, meta, selection.selectionSet);
    sel.childrenByType = childPlans.childrenByType;
    sel.abstractChildren = childPlans.abstractChildren;
  }
  return sel;
}

function buildAbstractFragment(
  ctx: ProjectionBuildCtx,
  abstractTypeName: string,
  fragment: InlineFragmentNode | FragmentDefinitionNode,
  gate: StitchRunIf | 'omit' | undefined,
  fragName: string | undefined,
): ProjectionSel {
  const cond =
    fragment.kind === Kind.INLINE_FRAGMENT
      ? fragment.typeCondition?.name.value
      : fragment.typeCondition.name.value;
  const nested = buildAbstractSelections(
    ctx,
    abstractTypeName,
    fragment.selectionSet.selections,
    undefined,
  );
  return {
    kind: 'fragment',
    gate: asSelGate(gate),
    fragName,
    abstractTypeCondition: cond != null && cond !== abstractTypeName ? cond : undefined,
    selections: nested,
  };
}
