import type { GraphQLObjectType } from 'graphql';
import { OBJECT_SUBSCHEMA_SYMBOL } from '@graphql-tools/delegate';
import { isDangerousObjectKey } from '@graphql-tools/utils';
import { collectProjectionFields } from '../plan/projection/collect.js';
import type { ProjectionFieldTypeMeta, ProjectionObjectPlan } from '../plan/projection/types.js';
import { isPlanResolvedField } from '../planResolvedFields.js';
import { copyExternalObjectAnnotations } from './annotations.js';
import { pushNonNullMissError, pushProjectionError } from './errors.js';
import { childResponsePath, noteMissedNonNullField } from './paths.js';
import { runtimeTypenameOf } from './resolveRuntimeType.js';
import type { ProjectionWalkCtx } from './walkContext.js';
import { projectPlannedValue } from './walkValue.js';

export function projectObjectWithPlan(
  ctx: ProjectionWalkCtx,
  plan: ProjectionObjectPlan,
  value: Record<string, any>,
  responsePath: ReadonlyArray<string | number> | null,
  objectType: GraphQLObjectType,
  abstractMeta?: ProjectionFieldTypeMeta,
): Record<string, any> | null {
  const fields = collectProjectionFields(plan, ctx.variableValues, ctx.variableDefaults);
  const projected = Object.create(null);
  for (const nested of fields) {
    if (nested.fieldName === '__typename') {
      projected[nested.responseKey] =
        (typeof value[nested.responseKey] === 'string' ? value[nested.responseKey] : undefined) ??
        runtimeTypenameOf(value, objectType);
      continue;
    }
    const hasResponseKey = Object.prototype.hasOwnProperty.call(value, nested.responseKey);
    const hasFieldName = Object.prototype.hasOwnProperty.call(value, nested.fieldName);
    if (!hasResponseKey && !hasFieldName) {
      if (nested.meta.isNonNull && ctx.enforceNonNullMisses) {
        const nestedPath = childResponsePath(ctx, responsePath, nested.responseKey);
        pushNonNullMissError(ctx, objectType.name, nested.fieldName, nested.fieldNodes, nestedPath);
        return null;
      }
      if (nested.meta.fieldConfig && !nested.meta.isNonNull) {
        projected[nested.responseKey] = null;
      }
      continue;
    }
    const raw = hasResponseKey ? value[nested.responseKey] : value[nested.fieldName];
    // Present key with undefined still counts as a missing non-null value.
    if (raw === undefined && nested.meta.isNonNull && ctx.enforceNonNullMisses) {
      const nestedPath = childResponsePath(ctx, responsePath, nested.responseKey);
      pushNonNullMissError(ctx, objectType.name, nested.fieldName, nested.fieldNodes, nestedPath);
      return null;
    }
    const fromSubgraph =
      OBJECT_SUBSCHEMA_SYMBOL in value && !isPlanResolvedField(value, nested.responseKey);
    const nestedPath = childResponsePath(ctx, responsePath, nested.responseKey);
    let projectedValue: any;
    try {
      projectedValue = projectPlannedValue(
        ctx,
        nested,
        raw,
        fromSubgraph,
        value,
        nestedPath,
        objectType,
      );
    } catch (err) {
      if (nested.meta.isNonNull) {
        if (!ctx.trackPaths) {
          noteMissedNonNullField(ctx);
        }
        throw err;
      }
      projected[nested.responseKey] = null;
      pushProjectionError(ctx, err, nested.fieldNodes, nestedPath);
      continue;
    }
    // Direct wire projection: null from a nested non-null bubble nulls this object.
    // Root-proxy leaves the null leaf for graphql-js completion.
    if (projectedValue == null && nested.meta.isNonNull && ctx.enforceNonNullMisses) {
      if (!ctx.trackPaths) {
        noteMissedNonNullField(ctx);
      }
      return null;
    }
    projected[nested.responseKey] = projectedValue;
  }

  if (
    abstractMeta &&
    (abstractMeta.typeKind === 'interface' || abstractMeta.typeKind === 'union') &&
    !Object.prototype.hasOwnProperty.call(projected, '__typename')
  ) {
    Object.defineProperty(projected, '__typename', {
      value: runtimeTypenameOf(value, objectType),
      enumerable: false,
      configurable: true,
      writable: true,
    });
  }

  if (!ctx.wireMode && !(OBJECT_SUBSCHEMA_SYMBOL in value)) {
    const fieldMap = objectType.getFields();
    for (const key of Object.keys(value as object)) {
      if (fieldMap[key] != null) {
        continue;
      }
      if (!Object.prototype.hasOwnProperty.call(projected, key) && !isDangerousObjectKey(key)) {
        Object.defineProperty(projected, key, {
          value: (value as Record<string, any>)[key],
          enumerable: false,
          writable: true,
          configurable: true,
        });
      }
    }
  }
  if (!ctx.wireMode) {
    copyExternalObjectAnnotations(value, projected);
  }
  return projected;
}
