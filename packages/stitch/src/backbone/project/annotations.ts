import {
  FIELD_SUBSCHEMA_MAP_SYMBOL as FIELD_SUBSCHEMA_MAP_SYMBOL_IMPORT,
  OBJECT_SUBSCHEMA_SYMBOL as OBJECT_SUBSCHEMA_SYMBOL_IMPORT,
  UNPATHED_ERRORS_SYMBOL as UNPATHED_ERRORS_SYMBOL_IMPORT,
} from '@graphql-tools/delegate';
import { copyPlanResolvedFields, PLAN_RESOLVED_KEYS } from '../planResolvedFields.js';

const FIELD_SUBSCHEMA_MAP_SYMBOL = FIELD_SUBSCHEMA_MAP_SYMBOL_IMPORT;
const OBJECT_SUBSCHEMA_SYMBOL = OBJECT_SUBSCHEMA_SYMBOL_IMPORT;
const UNPATHED_ERRORS_SYMBOL = UNPATHED_ERRORS_SYMBOL_IMPORT;

export function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Keep ExternalObject annotations across projection (aliases / entity hops). */
export function copyExternalObjectAnnotations(from: object, to: Record<string, any>): void {
  const src = from as any;
  if (OBJECT_SUBSCHEMA_SYMBOL in from) {
    Object.defineProperty(to, OBJECT_SUBSCHEMA_SYMBOL, {
      value: src[OBJECT_SUBSCHEMA_SYMBOL],
      writable: true,
      configurable: true,
    });
  }
  if (FIELD_SUBSCHEMA_MAP_SYMBOL in from) {
    Object.defineProperty(to, FIELD_SUBSCHEMA_MAP_SYMBOL, {
      value: src[FIELD_SUBSCHEMA_MAP_SYMBOL],
      writable: true,
      configurable: true,
    });
  }
  if (UNPATHED_ERRORS_SYMBOL in from) {
    Object.defineProperty(to, UNPATHED_ERRORS_SYMBOL, {
      value: src[UNPATHED_ERRORS_SYMBOL],
      writable: true,
      configurable: true,
    });
  }
  copyPlanResolvedFields(from, to);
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
    !(OBJECT_SUBSCHEMA_SYMBOL in value) &&
    !(FIELD_SUBSCHEMA_MAP_SYMBOL in value) &&
    !(UNPATHED_ERRORS_SYMBOL in value) &&
    !(PLAN_RESOLVED_KEYS in value)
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
