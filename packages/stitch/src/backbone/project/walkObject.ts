import type { GraphQLObjectType } from 'graphql';
import {
  FIELD_SUBSCHEMA_MAP_SYMBOL,
  OBJECT_SUBSCHEMA_SYMBOL,
  UNPATHED_ERRORS_SYMBOL,
} from '@graphql-tools/delegate';
import { isDangerousObjectKey } from '@graphql-tools/utils';
import { collectProjectionFields } from '../plan/projection/collect.js';
import type {
  ProjectionCollectedField,
  ProjectionFieldTypeMeta,
  ProjectionObjectPlan,
} from '../plan/projection/types.js';
import { isPlanResolvedField, PLAN_RESOLVED_KEYS } from '../planResolvedFields.js';
import { copyExternalObjectAnnotations, isPlainObject } from './annotations.js';
import { pushNonNullMissError, pushProjectionError } from './errors.js';
import { childResponsePath, noteMissedNonNullField } from './paths.js';
import { runtimeTypenameOf } from './resolveRuntimeType.js';
import type { ProjectionWalkCtx } from './walkContext.js';
import { projectPlannedValue } from './walkValue.js';

/** Built-in leaves whose serialize is identity for the given JS typeof. */
function isWireLeafIdentity(meta: ProjectionFieldTypeMeta, raw: unknown): boolean {
  if (meta.typeKind !== 'leaf') {
    return false;
  }
  const name = meta.leafType?.name;
  if (name === 'Boolean') {
    return typeof raw === 'boolean';
  }
  if (name === 'String' || name === 'ID') {
    return typeof raw === 'string' || typeof raw === 'number';
  }
  if (name === 'Int' || name === 'Float') {
    return typeof raw === 'number';
  }
  return false;
}

function stripWireAnnotations(value: Record<string, any>): void {
  Reflect.deleteProperty(value, OBJECT_SUBSCHEMA_SYMBOL);
  Reflect.deleteProperty(value, FIELD_SUBSCHEMA_MAP_SYMBOL);
  Reflect.deleteProperty(value, UNPATHED_ERRORS_SYMBOL);
  Reflect.deleteProperty(value, PLAN_RESOLVED_KEYS);
}

/**
 * Recurse into known concrete composites without the allocating walkValue
 * dispatch. Returns `undefined` when the value needs the full projector.
 */
function projectKnownComposite(
  ctx: ProjectionWalkCtx,
  field: ProjectionCollectedField,
  raw: unknown,
): unknown {
  if (Array.isArray(raw)) {
    // Keep the source list intact for two-pass error re-projection.
    const out = new Array(raw.length);
    for (let index = 0; index < raw.length; index++) {
      const item = raw[index];
      if (item == null) {
        out[index] = item;
        continue;
      }
      const projected = projectKnownComposite(ctx, field, item);
      if (projected === undefined) {
        return undefined;
      }
      out[index] = projected;
    }
    return out;
  }
  if (
    raw == null ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    !isPlainObject(raw) ||
    field.childrenByType == null
  ) {
    return undefined;
  }
  const typeName = (raw as { __typename?: unknown }).__typename;
  if (typeof typeName !== 'string') {
    return undefined;
  }
  const child = field.childrenByType[typeName];
  if (child?.objectType == null) {
    return undefined;
  }
  return projectObjectWithPlan(ctx, child, raw, null, child.objectType);
}

/**
 * Direct wire path without resolveTo/fromContext: strip unselected keys and
 * project children on the execute object. Falls back when aliases, abstract
 * arms, or a non-null miss need the allocating walk (second pass must see the
 * untouched source).
 */
function projectObjectInPlace(
  ctx: ProjectionWalkCtx,
  fields: readonly ProjectionCollectedField[],
  value: Record<string, any>,
  responsePath: ReadonlyArray<string | number> | null,
  objectType: GraphQLObjectType,
): Record<string, any> | null | undefined {
  // Null-proto bag instead of Set — same keep test, less allocation on the
  // hot in-place wire path (every projected object paid for a Set before).
  const keep: Record<string, 1> = Object.create(null);
  for (const nested of fields) {
    const responseKey = nested.responseKey;
    if (
      responseKey !== nested.fieldName ||
      nested.abstractChildren ||
      isDangerousObjectKey(responseKey)
    ) {
      return undefined;
    }
    if (nested.meta.isNonNull && value[responseKey] == null) {
      return undefined;
    }
    keep[responseKey] = 1;
  }
  for (const nested of fields) {
    const responseKey = nested.responseKey;
    // Re-check for CodeQL dataflow (same keys already rejected above).
    if (isDangerousObjectKey(responseKey)) {
      return undefined;
    }
    if (!Object.prototype.hasOwnProperty.call(value, responseKey)) {
      if (nested.meta.fieldConfig && !nested.meta.isNonNull) {
        value[responseKey] = null;
      }
      continue;
    }
    const raw = value[responseKey];
    if (raw == null || isWireLeafIdentity(nested.meta, raw)) {
      continue;
    }
    const direct = projectKnownComposite(ctx, nested, raw);
    if (direct !== undefined) {
      if (direct == null && nested.meta.isNonNull && ctx.enforceNonNullMisses) {
        if (!ctx.trackPaths) {
          noteMissedNonNullField(ctx);
        }
        return null;
      }
      if (direct !== raw) {
        value[responseKey] = direct;
      }
      continue;
    }
    const fromSubgraph =
      OBJECT_SUBSCHEMA_SYMBOL in value && !isPlanResolvedField(value, responseKey);
    const nestedPath = childResponsePath(ctx, responsePath, responseKey);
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
    } catch {
      // Error paths need the allocating walk + optional second pass with
      // response paths. Do not mutate; fall back with the source intact.
      return undefined;
    }
    if (projectedValue == null && nested.meta.isNonNull && ctx.enforceNonNullMisses) {
      return undefined;
    }
    if (projectedValue !== raw) {
      value[responseKey] = projectedValue;
    }
  }
  for (const key of Object.keys(value)) {
    if (isDangerousObjectKey(key)) {
      continue;
    }
    if (keep[key] !== 1) {
      Reflect.deleteProperty(value, key);
    }
  }
  stripWireAnnotations(value);
  // Match allocating walk: wire objects are null-prototype bags.
  if (Object.getPrototypeOf(value) !== null) {
    Object.setPrototypeOf(value, null);
  }
  return value;
}

export function projectObjectWithPlan(
  ctx: ProjectionWalkCtx,
  plan: ProjectionObjectPlan,
  value: Record<string, any>,
  responsePath: ReadonlyArray<string | number> | null,
  objectType: GraphQLObjectType,
  abstractMeta?: ProjectionFieldTypeMeta,
): Record<string, any> | null {
  const fields = collectProjectionFields(plan, ctx.variableValues, ctx.variableDefaults);
  if (ctx.inPlaceWire && !ctx.trackPaths && isPlainObject(value)) {
    const inPlace = projectObjectInPlace(ctx, fields, value, responsePath, objectType);
    if (inPlace !== undefined) {
      return inPlace;
    }
  }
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
