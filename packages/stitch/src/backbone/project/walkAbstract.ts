import { isAbstractType, isObjectType } from 'graphql';
import { OBJECT_SUBSCHEMA_SYMBOL as OBJECT_SUBSCHEMA_SYMBOL_IMPORT } from '@graphql-tools/delegate';
import { getHydratedSlotSource } from '../execute/hydrateEventPayload.js';
import {
  copyRuntimeTypenameMeta as copyRuntimeTypenameMetaImport,
  exposeRuntimeTypenameForAbstractCompletion as exposeRuntimeTypenameForAbstractCompletionImport,
  readRuntimeTypename,
  RUNTIME_TYPENAME,
} from '../execute/runtimeTypename.js';
import { collectProjectionFields as collectProjectionFieldsImport } from '../plan/projection/collect.js';
import type { ProjectionCollectedField } from '../plan/projection/types.js';
import { isPlanResolvedField as isPlanResolvedFieldImport } from '../planResolvedFields.js';
import {
  copyExternalObjectAnnotations as copyExternalObjectAnnotationsImport,
  hasOwnAnnotation as hasOwnAnnotationImport,
} from './annotations.js';
import { pushNonNullMissError, pushProjectionError } from './errors.js';
import { canReadByFieldName, markClientOwnedTypename } from './fieldName.js';
import {
  childResponsePath as childResponsePathImport,
  noteMissedNonNullField as noteMissedNonNullFieldImport,
} from './paths.js';
import type { ProjectionWalkCtx } from './walkContext.js';
import { projectPlannedValue as projectPlannedValueImport } from './walkValue.js';

const OBJECT_SUBSCHEMA_SYMBOL = OBJECT_SUBSCHEMA_SYMBOL_IMPORT;
const isPlanResolvedField = isPlanResolvedFieldImport;
const childResponsePath = childResponsePathImport;
const noteMissedNonNullField = noteMissedNonNullFieldImport;
const projectPlannedValue = projectPlannedValueImport;
const collectProjectionFields = collectProjectionFieldsImport;
const copyExternalObjectAnnotations = copyExternalObjectAnnotationsImport;
const hasOwnAnnotation = hasOwnAnnotationImport;
const copyRuntimeTypenameMeta = copyRuntimeTypenameMetaImport;
const exposeRuntimeTypenameForAbstractCompletion = exposeRuntimeTypenameForAbstractCompletionImport;

export function projectAbstractObject(
  ctx: ProjectionWalkCtx,
  field: ProjectionCollectedField,
  value: Record<string, any>,
  responsePath: ReadonlyArray<string | number> | null,
): Record<string, any> | null {
  const plan = field.abstractChildren!;
  const abstractType = field.meta.abstractType;
  // Plain `{}` (gateway #2816): V8 fast properties on the projected response.
  const projected: Record<string, any> = {};

  // Prefer RUNTIME_TYPENAME — never treat a client-owned `__typename` scalar as
  // the concrete arm for fragment selection.
  const runtimeName = readRuntimeTypename(value);
  const abstractArmOk = (cond: string): boolean => {
    if (runtimeName === cond) {
      return true;
    }
    if (runtimeName == null && cond) {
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
    ctx.variableCoercers,
    abstractArmOk,
  );

  const parentTypeName = runtimeName ?? plan.typeName ?? abstractType?.name ?? 'Unknown';

  for (const nested of fields) {
    const hasSourceKey = Object.hasOwn(value, nested.sourceKey);
    const hasFieldName = canReadByFieldName(
      nested,
      value,
      hasOwnAnnotation(value, OBJECT_SUBSCHEMA_SYMBOL),
    );
    if (nested.fieldName === '__typename') {
      projected[nested.responseKey] = readRuntimeTypename(value) ?? plan.typeName;
      continue;
    }
    if (!hasSourceKey && !hasFieldName) {
      if (nested.meta.isNonNull && ctx.enforceNonNullMisses) {
        const nestedPath = childResponsePath(ctx, responsePath, nested.responseKey);
        pushNonNullMissError(ctx, parentTypeName, nested.fieldName, nested.fieldNodes, nestedPath);
        return null;
      }
      continue;
    }
    let raw = hasSourceKey ? value[nested.sourceKey] : value[nested.fieldName];
    if (
      nested.sourceKey === '__typename' &&
      nested.fieldName !== '__typename' &&
      getHydratedSlotSource(value, nested.sourceKey) == null &&
      typeof raw === 'string' &&
      (value as Record<PropertyKey, unknown>)[RUNTIME_TYPENAME] === raw &&
      hasFieldName
    ) {
      raw = value[nested.fieldName];
    }
    if (raw === undefined && nested.meta.isNonNull && ctx.enforceNonNullMisses) {
      const nestedPath = childResponsePath(ctx, responsePath, nested.responseKey);
      pushNonNullMissError(ctx, parentTypeName, nested.fieldName, nested.fieldNodes, nestedPath);
      return null;
    }
    const fromSubgraph =
      hasOwnAnnotation(value, OBJECT_SUBSCHEMA_SYMBOL) &&
      !isPlanResolvedField(value, nested.sourceKey);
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
        abstractType,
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
    if (projectedValue == null && nested.meta.isNonNull && ctx.enforceNonNullMisses) {
      pushNonNullMissError(ctx, parentTypeName, nested.fieldName, nested.fieldNodes, nestedPath);
      return null;
    }
    projected[nested.responseKey] = projectedValue;
  }
  if (!ctx.wireMode) {
    if (ctx.projection.clientResponseKeys != null) {
      markClientOwnedTypename(fields, projected);
    }
    copyExternalObjectAnnotations(value, projected, ctx.projection.clientResponseKeys);
  }
  if (!ctx.wireMode && runtimeName != null) {
    Object.defineProperty(projected, RUNTIME_TYPENAME, {
      value: runtimeName,
      enumerable: false,
      configurable: true,
      writable: true,
    });
  }
  if (!ctx.wireMode) {
    copyRuntimeTypenameMeta(value as Record<string, unknown>, projected);
    if (runtimeName != null) {
      exposeRuntimeTypenameForAbstractCompletion(projected, runtimeName);
    }
  }
  return projected;
}
