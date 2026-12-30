import {
  isInterfaceType,
  isObjectType,
  Kind,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLObjectType,
  type GraphQLSchema,
  type OperationTypeNode,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import { getDefinedRootType } from '@graphql-tools/utils';
import type { ClientResponseKeys } from '../../clientResponseKeys.js';
import type { StitchRunIf } from '../../types.js';
import { buildChildPlans } from './buildChildren.js';
import type { ProjectionBuildCtx } from './buildCtx.js';
import { collectStableFields } from './collect.js';
import {
  andGates,
  asSelGate,
  gateFromDirectives,
  selectionsHaveVariableSkipInclude,
} from './gates.js';
import { buildFieldTypeMeta, isCompositeTypeKind } from './typeMeta.js';
import type { ProjectionObjectPlan, ProjectionSel } from './types.js';

function fragmentMatchesObject(
  schema: GraphQLSchema,
  typeConditionName: string | undefined,
  objectType: GraphQLObjectType,
): boolean {
  if (typeConditionName == null) {
    return true;
  }
  if (typeConditionName === objectType.name) {
    return true;
  }
  const cond = schema.getType(typeConditionName);
  if (cond == null) {
    return false;
  }
  if (isObjectType(cond)) {
    return cond === objectType;
  }
  if (isInterfaceType(cond)) {
    return schema.getPossibleTypes(cond).includes(objectType);
  }
  if ('getTypes' in cond && typeof (cond as any).getTypes === 'function') {
    return (cond as any).getTypes().includes(objectType);
  }
  return false;
}

/**
 * Build a collect execution for `objectType` against `selectionSet`.
 * Type conditions are resolved for this concrete type at plan time.
 */
export function buildObjectProjectionPlan(
  ctx: ProjectionBuildCtx,
  objectType: GraphQLObjectType,
  selectionSet: SelectionSetNode,
  cacheKeyExtra = '',
): ProjectionObjectPlan {
  const cacheKey = `${objectType.name}::${cacheKeyExtra}`;
  const cached = ctx.objectPlanCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  if (ctx.building.has(cacheKey)) {
    const shell: ProjectionObjectPlan = {
      typeName: objectType.name,
      objectType,
      selections: [],
    };
    ctx.objectPlanCache.set(cacheKey, shell);
    return shell;
  }
  ctx.building.add(cacheKey);
  const plan: ProjectionObjectPlan = {
    typeName: objectType.name,
    objectType,
    selections: [],
  };
  ctx.objectPlanCache.set(cacheKey, plan);

  plan.selections = buildSelections(ctx, objectType, selectionSet.selections, undefined);

  const hasVarGates =
    selectionsHaveVariableSkipInclude(selectionSet.selections) ||
    plan.selections.some(selHasVariableGate);
  if (hasVarGates) {
    plan.stable = false;
  } else {
    plan.stable = true;
    plan.fields = collectStableFields(plan.selections);
  }

  ctx.building.delete(cacheKey);
  return plan;
}

/** Shared fragment bodies are memoized by identity — cache gate checks too. */
const fragmentBodyGateCache = new WeakMap<readonly ProjectionSel[], boolean>();

function selHasVariableGate(sel: ProjectionSel): boolean {
  // Spread/inline wrapper gates are checked independently of the shared body.
  if (sel.gate != null && sel.gate.length > 0) {
    return true;
  }
  if (sel.kind === 'fragment') {
    const body = sel.selections;
    const cached = fragmentBodyGateCache.get(body);
    if (cached != null) {
      return cached;
    }
    const hasGate = body.some(selHasVariableGate);
    fragmentBodyGateCache.set(body, hasGate);
    return hasGate;
  }
  return false;
}

function buildSelections(
  ctx: ProjectionBuildCtx,
  objectType: GraphQLObjectType,
  selections: readonly SelectionNode[],
  inheritedGate: StitchRunIf | 'omit' | undefined,
): ProjectionSel[] {
  const out: ProjectionSel[] = [];
  for (const selection of selections) {
    const ownGate = gateFromDirectives(selection.directives);
    const gate = andGates(inheritedGate, ownGate);
    if (gate === 'omit') {
      continue;
    }
    if (selection.kind === Kind.FIELD) {
      out.push(buildFieldSel(ctx, objectType, selection, gate));
      continue;
    }
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      if (!fragmentMatchesObject(ctx.schema, selection.typeCondition?.name.value, objectType)) {
        continue;
      }
      out.push({
        kind: 'fragment',
        gate: asSelGate(gate),
        selections: buildSelections(ctx, objectType, selection.selectionSet.selections, undefined),
      });
      continue;
    }
    if (selection.kind === Kind.FRAGMENT_SPREAD) {
      const fragName = selection.name.value;
      const fragment = ctx.fragments[fragName];
      if (!fragment) {
        continue;
      }
      if (!fragmentMatchesObject(ctx.schema, fragment.typeCondition.name.value, objectType)) {
        continue;
      }
      out.push({
        kind: 'fragment',
        gate: asSelGate(gate),
        fragName,
        selections: memoizedFragmentBody(ctx, objectType, fragName, fragment.selectionSet),
      });
    }
  }
  return out;
}

/** Expand a named fragment body once per parent type; reuse across spreads. */
function memoizedFragmentBody(
  ctx: ProjectionBuildCtx,
  objectType: GraphQLObjectType,
  fragName: string,
  selectionSet: SelectionSetNode,
): ProjectionSel[] {
  const bodyKey = `${objectType.name}::frag:${fragName}`;
  const cached = ctx.fragmentBodyCache.get(bodyKey);
  if (cached) {
    return cached;
  }
  const body = buildSelections(ctx, objectType, selectionSet.selections, undefined);
  ctx.fragmentBodyCache.set(bodyKey, body);
  return body;
}

function buildFieldSel(
  ctx: ProjectionBuildCtx,
  objectType: GraphQLObjectType,
  fieldNode: FieldNode,
  gate: StitchRunIf | 'omit' | undefined,
): ProjectionSel {
  const fieldName = fieldNode.name.value;
  const sourceKey = fieldNode.alias?.value ?? fieldName;
  const field = fieldName === '__typename' ? null : objectType.getFields()[fieldName];
  const meta =
    fieldName === '__typename'
      ? {
          namedTypeName: 'String',
          typeKind: 'leaf' as const,
          isNonNull: true,
          listItemNullable: [] as const,
          outputType: undefined,
          fieldConfig: null,
        }
      : buildFieldTypeMeta(ctx.schema, field);

  const sel: Extract<ProjectionSel, { kind: 'field' }> = {
    kind: 'field',
    gate: asSelGate(gate),
    responseKey: ctx.clientResponseKeys?.get(sourceKey) ?? sourceKey,
    sourceKey,
    fieldName,
    fieldNode,
    meta,
  };

  if (fieldNode.selectionSet && isCompositeTypeKind(meta.typeKind)) {
    const childPlans = buildChildPlans(ctx, meta, fieldNode.selectionSet);
    sel.childrenByType = childPlans.childrenByType;
    sel.abstractChildren = childPlans.abstractChildren;
  }
  return sel;
}

/** Root projection plan for an operation. */
export function buildRootProjectionPlan(
  schema: GraphQLSchema,
  // OperationTypeNode enum (not string) — required for graphql@16 types.
  operation: { operation: OperationTypeNode; selectionSet: SelectionSetNode },
  fragments: Record<string, FragmentDefinitionNode>,
  clientResponseKeys?: ClientResponseKeys,
): ProjectionObjectPlan {
  const rootType = getDefinedRootType(schema, operation.operation);
  const ctx: ProjectionBuildCtx = {
    schema,
    fragments,
    clientResponseKeys,
    objectPlanCache: new Map(),
    building: new Set(),
    fragmentBodyCache: new Map(),
  };
  return buildObjectProjectionPlan(ctx, rootType, operation.selectionSet, 'root');
}
