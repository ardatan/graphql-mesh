import {
  FIELD_SUBSCHEMA_MAP_SYMBOL as FIELD_SUBSCHEMA_MAP_SYMBOL_IMPORT,
  OBJECT_SUBSCHEMA_SYMBOL as OBJECT_SUBSCHEMA_SYMBOL_IMPORT,
  UNPATHED_ERRORS_SYMBOL as UNPATHED_ERRORS_SYMBOL_IMPORT,
  withClientErrorPaths as withClientErrorPathsImport,
  type ClientResponseKeys,
} from '@graphql-tools/delegate';
import {
  copyPlanResolvedFields as copyPlanResolvedFieldsImport,
  PLAN_RESOLVED_KEYS,
} from '../planResolvedFields.js';

const FIELD_SUBSCHEMA_MAP_SYMBOL = FIELD_SUBSCHEMA_MAP_SYMBOL_IMPORT;
const OBJECT_SUBSCHEMA_SYMBOL = OBJECT_SUBSCHEMA_SYMBOL_IMPORT;
const UNPATHED_ERRORS_SYMBOL = UNPATHED_ERRORS_SYMBOL_IMPORT;
const copyPlanResolvedFields = copyPlanResolvedFieldsImport;
const withClientErrorPaths = withClientErrorPathsImport;
const hasOwn = Object.prototype.hasOwnProperty;

/** Own-property probe; avoids `in` prototype walks on hot projection objects. */
export function hasOwnAnnotation(value: object, key: PropertyKey): boolean {
  return hasOwn.call(value, key);
}

export function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Field to subschema map keyed by the names the client used. */
function withClientFieldNames<T>(
  map: Record<string, T> | undefined,
  keys: ClientResponseKeys | undefined,
): Record<string, T> | undefined {
  if (map == null || keys == null) {
    return map;
  }
  const out: Record<string, T> = { ...map };
  for (const [internalKey, clientKey] of keys) {
    if (hasOwn.call(map, internalKey)) {
      Object.defineProperty(out, clientKey, {
        value: map[internalKey],
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
  }
  return out;
}

/** Keep ExternalObject annotations across projection (aliases / entity nodes). */
export function copyExternalObjectAnnotations(
  from: object,
  to: Record<string, any>,
  clientResponseKeys?: ClientResponseKeys,
): void {
  const src = from as any;
  if (hasOwnAnnotation(from, OBJECT_SUBSCHEMA_SYMBOL)) {
    Object.defineProperty(to, OBJECT_SUBSCHEMA_SYMBOL, {
      value: src[OBJECT_SUBSCHEMA_SYMBOL],
      writable: true,
      configurable: true,
    });
  }
  if (hasOwnAnnotation(from, FIELD_SUBSCHEMA_MAP_SYMBOL)) {
    Object.defineProperty(to, FIELD_SUBSCHEMA_MAP_SYMBOL, {
      value: withClientFieldNames(src[FIELD_SUBSCHEMA_MAP_SYMBOL], clientResponseKeys),
      writable: true,
      configurable: true,
    });
  }
  if (hasOwnAnnotation(from, UNPATHED_ERRORS_SYMBOL)) {
    Object.defineProperty(to, UNPATHED_ERRORS_SYMBOL, {
      value: withClientErrorPaths(src[UNPATHED_ERRORS_SYMBOL], clientResponseKeys),
      writable: true,
      configurable: true,
    });
  }
  copyPlanResolvedFields(from, to, clientResponseKeys);
}

/**
 * Fetch execution stamps OBJECT_SUBSCHEMA_SYMBOL onto every plain object,
 * including JSON-scalar payloads. Identity leaf serialize would otherwise
 * leak those symbols to clients — clone enumerable own keys only.
 */
export function stripExternalAnnotationsForClient(value: any): any {
  if (value == null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(stripExternalAnnotationsForClient);
  }
  if (
    !hasOwnAnnotation(value, OBJECT_SUBSCHEMA_SYMBOL) &&
    !hasOwnAnnotation(value, FIELD_SUBSCHEMA_MAP_SYMBOL) &&
    !hasOwnAnnotation(value, UNPATHED_ERRORS_SYMBOL) &&
    !hasOwnAnnotation(value, PLAN_RESOLVED_KEYS)
  ) {
    return value;
  }
  if (!isPlainObject(value)) {
    return value;
  }
  const out = Object.create(null);
  for (const key of Object.keys(value as object)) {
    out[key] = stripExternalAnnotationsForClient((value as Record<string, any>)[key]);
  }
  return out;
}
