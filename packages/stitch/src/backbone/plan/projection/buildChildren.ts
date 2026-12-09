import { isObjectType, type SelectionSetNode } from 'graphql';
import { buildAbstractProjectionPlan } from './buildAbstract.js';
import type { ProjectionBuildCtx } from './buildCtx.js';
import { buildObjectProjectionPlan } from './buildObject.js';
import { selectionCacheKey } from './selectionKey.js';
import type { ProjectionFieldTypeMeta, ProjectionObjectPlan } from './types.js';

export function buildChildPlans(
  ctx: ProjectionBuildCtx,
  meta: ProjectionFieldTypeMeta,
  selectionSet: SelectionSetNode,
): {
  childrenByType: Record<string, ProjectionObjectPlan>;
  abstractChildren?: ProjectionObjectPlan;
} {
  const childrenByType: Record<string, ProjectionObjectPlan> = Object.create(null);
  if (meta.typeKind === 'object' && meta.namedTypeName) {
    const t = ctx.schema.getType(meta.namedTypeName);
    if (isObjectType(t)) {
      const extra = selectionCacheKey(selectionSet);
      childrenByType[t.name] = buildObjectProjectionPlan(ctx, t, selectionSet, extra);
    }
    return { childrenByType };
  }
  if ((meta.typeKind === 'interface' || meta.typeKind === 'union') && meta.possibleTypeNames) {
    const extra = selectionCacheKey(selectionSet);
    for (const name of meta.possibleTypeNames) {
      const t = ctx.schema.getType(name);
      if (isObjectType(t)) {
        childrenByType[name] = buildObjectProjectionPlan(ctx, t, selectionSet, extra);
      }
    }
    if (meta.typeKind === 'interface' && meta.namedTypeName) {
      return {
        childrenByType,
        abstractChildren: buildAbstractProjectionPlan(ctx, meta.namedTypeName, selectionSet, extra),
      };
    }
    return { childrenByType };
  }
  return { childrenByType };
}
