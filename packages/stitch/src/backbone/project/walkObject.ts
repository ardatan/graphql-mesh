import type { GraphQLObjectType } from 'graphql';
import {
  FIELD_SUBSCHEMA_MAP_SYMBOL as FIELD_SUBSCHEMA_MAP_SYMBOL_IMPORT,
  OBJECT_SUBSCHEMA_SYMBOL as OBJECT_SUBSCHEMA_SYMBOL_IMPORT,
  UNPATHED_ERRORS_SYMBOL as UNPATHED_ERRORS_SYMBOL_IMPORT,
} from '@graphql-tools/delegate';
import { isDangerousObjectKey as isDangerousObjectKeyImport } from '@graphql-tools/utils';
import {
  copyRuntimeTypenameMeta,
  enumerableTypenameIsClientResponse,
  exposeRuntimeTypenameForAbstractCompletion,
  readStoredRuntimeTypename,
  RUNTIME_TYPENAME,
} from '../execute/runtimeTypename.js';
import { collectProjectionFields as collectProjectionFieldsImport } from '../plan/projection/collect.js';
import type {
  ProjectionCollectedField,
  ProjectionFieldTypeMeta,
  ProjectionObjectPlan,
} from '../plan/projection/types.js';
import {
  isPlanResolvedField as isPlanResolvedFieldImport,
  PLAN_RESOLVED_KEYS,
} from '../planResolvedFields.js';
import {
  copyExternalObjectAnnotations as copyExternalObjectAnnotationsImport,
  hasOwnAnnotation as hasOwnAnnotationImport,
  isPlainObject as isPlainObjectImport,
} from './annotations.js';
import { pushNonNullMissError, pushProjectionError } from './errors.js';
import { canReadByFieldName, markClientOwnedTypename } from './fieldName.js';
import {
  childResponsePath as childResponsePathImport,
  noteMissedNonNullField as noteMissedNonNullFieldImport,
} from './paths.js';
import { runtimeTypenameOf } from './resolveRuntimeType.js';
import type { ProjectionWalkCtx } from './walkContext.js';
import { projectPlannedValue as projectPlannedValueImport } from './walkValue.js';

// Capture live ESM bindings once (gateway #2816 / vitest export-getter tax).
const FIELD_SUBSCHEMA_MAP_SYMBOL = FIELD_SUBSCHEMA_MAP_SYMBOL_IMPORT;
const OBJECT_SUBSCHEMA_SYMBOL = OBJECT_SUBSCHEMA_SYMBOL_IMPORT;
const UNPATHED_ERRORS_SYMBOL = UNPATHED_ERRORS_SYMBOL_IMPORT;
const isDangerousObjectKey = isDangerousObjectKeyImport;
const isPlanResolvedField = isPlanResolvedFieldImport;
const childResponsePath = childResponsePathImport;
const noteMissedNonNullField = noteMissedNonNullFieldImport;
const projectPlannedValue = projectPlannedValueImport;
const collectProjectionFields = collectProjectionFieldsImport;
const isPlainObject = isPlainObjectImport;
const copyExternalObjectAnnotations = copyExternalObjectAnnotationsImport;
const hasOwnAnnotation = hasOwnAnnotationImport;

/** GraphQL Int bounds (graphql-js GRAPHQL_MAX_INT / GRAPHQL_MIN_INT). */
const GRAPHQL_MAX_INT = 2147483647;
const GRAPHQL_MIN_INT = -2147483648;

/**
 * Built-in leaves whose serialize is a no-op for this JS value. Must match
 * graphql-js: String/ID only accept strings here (numbers coerce), Int needs
 * an in-range integer, Float needs a finite number.
 */
function isWireLeafIdentity(meta: ProjectionFieldTypeMeta, raw: unknown): boolean {
  if (meta.typeKind !== 'leaf') {
    return false;
  }
  const name = meta.leafType?.name;
  if (name === 'Boolean') {
    return typeof raw === 'boolean';
  }
  if (name === 'String' || name === 'ID') {
    return typeof raw === 'string';
  }
  if (name === 'Int') {
    return (
      typeof raw === 'number' &&
      Number.isInteger(raw) &&
      raw <= GRAPHQL_MAX_INT &&
      raw >= GRAPHQL_MIN_INT
    );
  }
  if (name === 'Float') {
    return typeof raw === 'number' && Number.isFinite(raw);
  }
  return false;
}

function stripWireAnnotations(value: Record<string, any>): void {
  if (hasOwnAnnotation(value, OBJECT_SUBSCHEMA_SYMBOL)) {
    Reflect.deleteProperty(value, OBJECT_SUBSCHEMA_SYMBOL);
  }
  if (hasOwnAnnotation(value, FIELD_SUBSCHEMA_MAP_SYMBOL)) {
    Reflect.deleteProperty(value, FIELD_SUBSCHEMA_MAP_SYMBOL);
  }
  if (hasOwnAnnotation(value, UNPATHED_ERRORS_SYMBOL)) {
    Reflect.deleteProperty(value, UNPATHED_ERRORS_SYMBOL);
  }
  if (hasOwnAnnotation(value, PLAN_RESOLVED_KEYS)) {
    Reflect.deleteProperty(value, PLAN_RESOLVED_KEYS);
  }
}

function listItemTypeIsNullable(meta: ProjectionFieldTypeMeta, depth: number): boolean {
  if (depth >= meta.listItemNullable.length) {
    return true;
  }
  return meta.listItemNullable[depth]!;
}

type InPlaceFieldsPrep = {
  /** False when aliases / abstract arms / dangerous keys force allocating walk. */
  ok: boolean;
  keep: Record<string, 1>;
};

const inPlaceFieldsPrep = new WeakMap<readonly ProjectionCollectedField[], InPlaceFieldsPrep>();

function prepInPlaceFields(fields: readonly ProjectionCollectedField[]): InPlaceFieldsPrep {
  const cached = inPlaceFieldsPrep.get(fields);
  if (cached != null) {
    return cached;
  }
  const keep: Record<string, 1> = Object.create(null);
  for (const nested of fields) {
    const responseKey = nested.responseKey;
    // GraphQL names cannot be __proto__/constructor/prototype; still guard for
    // CodeQL and any non-plan caller that reuses this helper.
    if (
      responseKey !== nested.fieldName ||
      nested.abstractChildren ||
      isDangerousObjectKey(responseKey)
    ) {
      const failed: InPlaceFieldsPrep = { ok: false, keep };
      inPlaceFieldsPrep.set(fields, failed);
      return failed;
    }
    keep[responseKey] = 1;
  }
  const prep: InPlaceFieldsPrep = { ok: true, keep };
  inPlaceFieldsPrep.set(fields, prep);
  return prep;
}

/**
 * Recurse into known concrete composites without the allocating walkValue
 * dispatch. Returns `undefined` when the value needs the full projector.
 * Thread `responsePath` so function-field / resolveType caches stay site-local
 * even under `childrenByType` short-circuit (never collapse to a bare key).
 */
function projectKnownComposite(
  ctx: ProjectionWalkCtx,
  field: ProjectionCollectedField,
  raw: unknown,
  responsePath: ReadonlyArray<string | number> | null,
  objectFromSubgraph: boolean,
  listDepth = 0,
): unknown {
  if (Array.isArray(raw)) {
    // Keep the source list intact for two-pass error re-projection.
    const out = new Array(raw.length);
    const itemNullable = listItemTypeIsNullable(field.meta, listDepth);
    for (let index = 0; index < raw.length; index++) {
      const item = raw[index];
      if (item == null) {
        if (!itemNullable) {
          // [Item!]: null item nulls the whole list.
          if (!ctx.trackPaths) {
            noteMissedNonNullField(ctx);
          }
          return null;
        }
        out[index] = item;
        continue;
      }
      const itemPath = childResponsePath(ctx, responsePath, index);
      const projected = projectKnownComposite(
        ctx,
        field,
        item,
        itemPath,
        objectFromSubgraph,
        listDepth + 1,
      );
      if (projected === undefined) {
        return undefined;
      }
      if (projected == null && !itemNullable) {
        if (!ctx.trackPaths) {
          noteMissedNonNullField(ctx);
        }
        return null;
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
  const record = raw as Record<string, unknown>;
  const stored = readStoredRuntimeTypename(record);
  // Client-owned `__typename` is the alias value, not the union member.
  // Prefer the stored runtime stamp; fall back to an unmarked enumerable
  // typename only when the key is not a client response.
  const typeName =
    stored ??
    (enumerableTypenameIsClientResponse(record)
      ? undefined
      : typeof record.__typename === 'string'
        ? record.__typename
        : undefined);
  if (typeof typeName !== 'string') {
    return undefined;
  }
  const child = field.childrenByType[typeName];
  if (child?.objectType == null) {
    return undefined;
  }
  return projectObjectWithPlan(
    ctx,
    child,
    raw,
    responsePath,
    child.objectType,
    undefined,
    objectFromSubgraph,
  );
}

type PendingInPlaceWrite = { kind: 'set'; key: string; value: any } | { kind: 'skip' };

/**
 * Direct wire path without resolveTo/fromContext: strip unselected keys and
 * project children on the execute object. Falls back when aliases, abstract
 * arms, or a non-null miss need the allocating walk (second pass must see the
 * untouched source).
 *
 * Writes are deferred until every field succeeds so a mid-object fallback
 * leaves the source pristine. Nested projection runs with in-place disabled
 * so children are not mutated before this object commits.
 */
function projectObjectInPlace(
  ctx: ProjectionWalkCtx,
  fields: readonly ProjectionCollectedField[],
  value: Record<string, any>,
  responsePath: ReadonlyArray<string | number> | null,
  objectType: GraphQLObjectType,
  objectFromSubgraph: boolean,
): Record<string, any> | null | undefined {
  // Stable projection field lists are plan-cached identities — prep keep bag
  // once per list instead of per projected object (node/projection fusion).
  const prep = prepInPlaceFields(fields);
  if (!prep.ok) {
    return undefined;
  }
  const keep = prep.keep;
  const objectIsSubgraph = objectFromSubgraph || hasOwnAnnotation(value, OBJECT_SUBSCHEMA_SYMBOL);
  for (const nested of fields) {
    const responseKey = nested.responseKey;
    if (nested.meta.isNonNull && value[responseKey] == null) {
      return undefined;
    }
  }

  const pending: PendingInPlaceWrite[] = [];
  const wasInPlace = ctx.inPlaceWire;
  // Nested in-place would mutate shared children before this object commits.
  ctx.inPlaceWire = false;
  try {
    for (const nested of fields) {
      const responseKey = nested.responseKey;
      // Local guard: CodeQL does not treat prepInPlaceFields' isDangerousObjectKey
      // check as proving responseKey safe at these write sites.
      if (isDangerousObjectKey(responseKey)) {
        continue;
      }
      if (!Object.hasOwn(value, responseKey)) {
        if (nested.meta.fieldConfig && !nested.meta.isNonNull) {
          pending.push({ kind: 'set', key: responseKey, value: null });
        }
        continue;
      }
      const raw = value[responseKey];
      if (raw == null || isWireLeafIdentity(nested.meta, raw)) {
        pending.push({ kind: 'skip' });
        continue;
      }
      const nestedPath = childResponsePath(ctx, responsePath, responseKey);
      const fromSubgraph = objectIsSubgraph && !isPlanResolvedField(value, responseKey);
      const direct = projectKnownComposite(ctx, nested, raw, nestedPath, fromSubgraph);
      if (direct !== undefined) {
        if (direct == null && nested.meta.isNonNull && ctx.enforceNonNullMisses) {
          if (!ctx.trackPaths) {
            noteMissedNonNullField(ctx);
          }
          return null;
        }
        if (direct !== raw) {
          pending.push({ kind: 'set', key: responseKey, value: direct });
        } else {
          pending.push({ kind: 'skip' });
        }
        continue;
      }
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
        pending.push({ kind: 'set', key: responseKey, value: projectedValue });
      } else {
        pending.push({ kind: 'skip' });
      }
    }
  } finally {
    ctx.inPlaceWire = wasInPlace;
  }

  // Own enumerable dangerous keys (e.g. `constructor`) cannot be stripped
  // safely via Reflect.deleteProperty semantics consumers expect — fall back
  // so allocating projection omits them from the wire object.
  for (const key of Object.keys(value)) {
    if (keep[key] !== 1 && isDangerousObjectKey(key)) {
      return undefined;
    }
  }

  // Apply immediately on the happy path (federation hot cell). Deferring
  // every object behind pendingInPlaceCommits was a CR trade-off that cost
  // measurable Hz; rare sibling-miss retries fall back to allocating walk.
  for (const write of pending) {
    if (write.kind === 'set') {
      if (isDangerousObjectKey(write.key)) {
        continue;
      }
      value[write.key] = write.value;
    }
  }
  for (const key of Object.keys(value)) {
    if (keep[key] !== 1) {
      Reflect.deleteProperty(value, key);
    }
  }
  // Plain-bag lean wire: only the root bag carries OBJECT_SUBSCHEMA; nested
  // objects inherit fromSubgraph via threading — skip annotation delete +
  // setPrototypeOf when already clean.
  if (
    hasOwnAnnotation(value, OBJECT_SUBSCHEMA_SYMBOL) ||
    hasOwnAnnotation(value, FIELD_SUBSCHEMA_MAP_SYMBOL) ||
    hasOwnAnnotation(value, UNPATHED_ERRORS_SYMBOL) ||
    hasOwnAnnotation(value, PLAN_RESOLVED_KEYS)
  ) {
    stripWireAnnotations(value);
  }
  // Null-proto for V8 / #2816 shape (lean wire bags).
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
  /**
   * When true, this object came from a subgraph-annotated parent field even if
   * the object itself was not deep-stamped (`skipDeep` wire annotate).
   */
  objectFromSubgraph = false,
): Record<string, any> | null {
  const fields = collectProjectionFields(plan, ctx.variableValues, ctx.variableCoercers);
  const objectIsSubgraph = objectFromSubgraph || hasOwnAnnotation(value, OBJECT_SUBSCHEMA_SYMBOL);
  if (ctx.inPlaceWire && !ctx.trackPaths && isPlainObject(value)) {
    const inPlace = projectObjectInPlace(
      ctx,
      fields,
      value,
      responsePath,
      objectType,
      objectIsSubgraph,
    );
    if (inPlace !== undefined) {
      return inPlace;
    }
  }
  // Plain `{}` (gateway #2816): V8 fast properties when building/stringifying.
  // Response keys are GraphQL names; dangerous keys are still guarded below.
  const projected: Record<string, any> = {};
  for (const nested of fields) {
    if (nested.fieldName === '__typename') {
      projected[nested.responseKey] =
        (typeof value[nested.sourceKey] === 'string' ? value[nested.sourceKey] : undefined) ??
        runtimeTypenameOf(value, objectType);
      continue;
    }
    const hasSourceKey = Object.hasOwn(value, nested.sourceKey);
    if (!hasSourceKey && !canReadByFieldName(nested, value, objectIsSubgraph)) {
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
    const raw = hasSourceKey ? value[nested.sourceKey] : value[nested.fieldName];
    // Present key with undefined still counts as a missing non-null value.
    if (raw === undefined && nested.meta.isNonNull && ctx.enforceNonNullMisses) {
      const nestedPath = childResponsePath(ctx, responsePath, nested.responseKey);
      pushNonNullMissError(ctx, objectType.name, nested.fieldName, nested.fieldNodes, nestedPath);
      return null;
    }
    const fromSubgraph = objectIsSubgraph && !isPlanResolvedField(value, nested.sourceKey);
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
    // Root-proxy leaves the null leaf for graphql-js completion. Emit a path
    // error when nothing upstream already explains this null.
    if (projectedValue == null && nested.meta.isNonNull && ctx.enforceNonNullMisses) {
      pushNonNullMissError(ctx, objectType.name, nested.fieldName, nested.fieldNodes, nestedPath);
      return null;
    }
    projected[nested.responseKey] = projectedValue;
  }

  if (!ctx.wireMode && ctx.projection.clientResponseKeys != null) {
    markClientOwnedTypename(fields, projected);
  }

  if (
    abstractMeta &&
    (abstractMeta.typeKind === 'interface' || abstractMeta.typeKind === 'union')
  ) {
    const runtimeName = runtimeTypenameOf(value, objectType);
    // Always keep a stamp graphql-js resolveType can read. Client-owned
    // `__typename: id` occupies the enumerable key, so GraphQL.js must not
    // treat that id as the abstract runtime type.
    Object.defineProperty(projected, RUNTIME_TYPENAME, {
      value: runtimeName,
      enumerable: false,
      configurable: true,
      writable: true,
    });
    if (!Object.hasOwn(projected, '__typename')) {
      Object.defineProperty(projected, '__typename', {
        value: runtimeName,
        enumerable: false,
        configurable: true,
        writable: true,
      });
    }
    copyRuntimeTypenameMeta(value as Record<string, unknown>, projected);
    Object.defineProperty(projected, RUNTIME_TYPENAME, {
      value: runtimeName,
      enumerable: false,
      configurable: true,
      writable: true,
    });
    if (!ctx.wireMode) {
      exposeRuntimeTypenameForAbstractCompletion(projected, runtimeName);
    }
  }

  if (!ctx.wireMode && !hasOwnAnnotation(value, OBJECT_SUBSCHEMA_SYMBOL)) {
    const fieldMap = objectType.getFields();
    for (const key of Object.keys(value as object)) {
      if (fieldMap[key] != null || ctx.projection.clientResponseKeys?.has(key)) {
        continue;
      }
      if (!Object.hasOwn(projected, key) && !isDangerousObjectKey(key)) {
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
    copyExternalObjectAnnotations(value, projected, ctx.projection.clientResponseKeys);
  }
  return projected;
}
