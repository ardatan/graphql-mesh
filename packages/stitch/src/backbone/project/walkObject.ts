import type { GraphQLObjectType } from 'graphql';
import { OBJECT_SUBSCHEMA_SYMBOL } from '@graphql-tools/delegate';
import { isDangerousObjectKey } from '@graphql-tools/utils';
import { collectProjectionFields } from '../plan/projection/collect.js';
import type { ProjectionFieldTypeMeta, ProjectionObjectPlan } from '../plan/projection/types.js';
import { isPlanResolvedField } from '../planResolvedFields.js';
import { copyExternalObjectAnnotations } from './annotations.js';
import { pushProjectionError } from './errors.js';
import { runtimeTypenameOf } from './resolveRuntimeType.js';
import type { ProjectionWalkCtx } from './walkContext.js';
import { projectPlannedValue } from './walkValue.js';

export function projectObjectWithPlan(
  ctx: ProjectionWalkCtx,
  plan: ProjectionObjectPlan,
  value: Record<string, any>,
  responsePath: ReadonlyArray<string | number>,
  objectType: GraphQLObjectType,
  abstractMeta?: ProjectionFieldTypeMeta,
): Record<string, any> {
  const fields = collectProjectionFields(plan, ctx.variableValues, ctx.variableDefaults);
  const projected = Object.create(null);
  for (const nested of fields) {
    if (nested.fieldName === '__typename') {
      projected[nested.responseKey] =
        (typeof value[nested.responseKey] === 'string' ? value[nested.responseKey] : undefined) ??
        runtimeTypenameOf(value, objectType);
      continue;
    }
    if (
      !Object.prototype.hasOwnProperty.call(value, nested.responseKey) &&
      !Object.prototype.hasOwnProperty.call(value, nested.fieldName)
    ) {
      if (nested.meta.fieldConfig && !nested.meta.isNonNull) {
        projected[nested.responseKey] = null;
      }
      continue;
    }
    const raw = Object.prototype.hasOwnProperty.call(value, nested.responseKey)
      ? value[nested.responseKey]
      : value[nested.fieldName];
    const fromSubgraph =
      OBJECT_SUBSCHEMA_SYMBOL in value && !isPlanResolvedField(value, nested.responseKey);
    const nestedPath = [...responsePath, nested.responseKey];
    try {
      projected[nested.responseKey] = projectPlannedValue(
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
        throw err;
      }
      projected[nested.responseKey] = null;
      pushProjectionError(ctx.result, err, nested.fieldNodes, nestedPath);
    }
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

  if (!(OBJECT_SUBSCHEMA_SYMBOL in value)) {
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
  copyExternalObjectAnnotations(value, projected);
  return projected;
}
