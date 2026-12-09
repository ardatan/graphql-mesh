import { isAbstractType, isObjectType } from 'graphql';
import { OBJECT_SUBSCHEMA_SYMBOL } from '@graphql-tools/delegate';
import { getHydratedSlotSource } from '../execute/hydrateEventPayload.js';
import { readRuntimeTypename, RUNTIME_TYPENAME } from '../execute/runtimeTypename.js';
import { collectProjectionFields } from '../plan/projection/collect.js';
import type { ProjectionCollectedField } from '../plan/projection/types.js';
import { isPlanResolvedField } from '../planResolvedFields.js';
import { copyExternalObjectAnnotations } from './annotations.js';
import { pushProjectionError } from './errors.js';
import type { ProjectionWalkCtx } from './walkContext.js';
import { projectPlannedValue } from './walkValue.js';

export function projectAbstractObject(
  ctx: ProjectionWalkCtx,
  field: ProjectionCollectedField,
  value: Record<string, any>,
  responsePath: ReadonlyArray<string | number>,
): Record<string, any> {
  const plan = field.abstractChildren!;
  const abstractType = field.meta.abstractType;
  const projected = Object.create(null);

  const abstractArmOk = (cond: string): boolean => {
    if (value.__typename === cond) {
      return true;
    }
    if (!value.__typename && cond) {
      const concrete = ctx.schema.getType(cond);
      if (
        isObjectType(concrete) &&
        abstractType != null &&
        isAbstractType(abstractType) &&
        ctx.schema.isSubType(abstractType, concrete)
      ) {
        return true;
      }
    }
    return false;
  };

  const fields = collectProjectionFields(
    plan,
    ctx.variableValues,
    ctx.variableDefaults,
    abstractArmOk,
  );

  for (const nested of fields) {
    const hasResponseKey = Object.prototype.hasOwnProperty.call(value, nested.responseKey);
    const hasFieldName = Object.prototype.hasOwnProperty.call(value, nested.fieldName);
    if (nested.fieldName === '__typename') {
      projected[nested.responseKey] =
        readRuntimeTypename(value) ??
        (typeof value.__typename === 'string' ? value.__typename : undefined) ??
        plan.typeName;
      continue;
    }
    if (!hasResponseKey && !hasFieldName) {
      continue;
    }
    let raw = hasResponseKey ? value[nested.responseKey] : value[nested.fieldName];
    if (
      nested.responseKey === '__typename' &&
      nested.fieldName !== '__typename' &&
      getHydratedSlotSource(value, nested.responseKey) == null &&
      typeof raw === 'string' &&
      (value as Record<PropertyKey, unknown>)[RUNTIME_TYPENAME] === raw &&
      hasFieldName
    ) {
      raw = value[nested.fieldName];
    }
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
        abstractType,
      );
    } catch (err) {
      if (nested.meta.isNonNull) {
        throw err;
      }
      projected[nested.responseKey] = null;
      pushProjectionError(ctx.result, err, nested.fieldNodes, nestedPath);
    }
  }
  copyExternalObjectAnnotations(value, projected);
  return projected;
}
