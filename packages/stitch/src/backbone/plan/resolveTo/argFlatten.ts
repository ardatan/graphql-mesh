import { getInterpolationKeys, stringInterpolator } from '@graphql-mesh/string-interpolation';
import {
  normalizeInterpolationAliasKey,
  type ResolveToArgMap,
  type ResolveToArgValue,
} from './argPath.js';

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Flatten nested plain-object `@resolveTo` arg maps to dotted destinations
 * (`{ input: { id: '{root.id}', days: 1 } }` -> `{ 'input.id': '{root.id}', 'input.days': 1 }`).
 * Preserves strings, numbers, booleans, null, arrays, and explicit empty objects `{}`.
 */
export function flattenSourceArgTemplates(
  sourceArgs: ResolveToArgMap | undefined,
  prefix = '',
): Record<string, ResolveToArgValue> {
  const out: Record<string, ResolveToArgValue> = {};
  if (!sourceArgs) {
    return out;
  }
  for (const [key, value] of Object.entries(sourceArgs)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      value === null ||
      Array.isArray(value)
    ) {
      out[path] = value;
      continue;
    }
    if (isPlainObject(value)) {
      const nested = flattenSourceArgTemplates(value as ResolveToArgMap, path);
      if (Object.keys(nested).length > 0) {
        Object.assign(out, nested);
      } else {
        out[path] = {};
      }
    }
  }
  return out;
}

/**
 * BatchFetch merges `sourceArgs` + `additionalArgs` into leaf templates.
 * Flatten each map first so nested leaves under the same top-level key compose
 * (`filter.country` from sourceArgs + `filter.language` from additionalArgs).
 * Exact leaf collisions: `additionalArgs` wins (spread order).
 */
export function mergeFlattenedResolveToArgTemplates(
  sourceArgs: ResolveToArgMap | undefined,
  additionalArgs: ResolveToArgMap | undefined,
): Record<string, ResolveToArgValue> {
  return {
    ...flattenSourceArgTemplates(sourceArgs),
    ...flattenSourceArgTemplates(additionalArgs),
  };
}

/** Recursively collect every string leaf inside a `ResolveToArgValue` or template map. */
export function collectResolveToArgStrings(
  value: ResolveToArgValue | Record<string, ResolveToArgValue> | undefined,
  out: string[] = [],
): string[] {
  if (value == null) {
    return out;
  }
  if (typeof value === 'string') {
    out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectResolveToArgStrings(item, out);
    }
    return out;
  }
  if (typeof value === 'object') {
    for (const v of Object.values(value)) {
      collectResolveToArgStrings(v, out);
    }
  }
  return out;
}

/** True when any string leaf in `templates` references `{args…}` interpolation keys. */
export function templatesNeedFieldArgs(
  templates: Record<string, ResolveToArgValue> | undefined,
): boolean {
  if (!templates) {
    return false;
  }
  for (const expr of collectResolveToArgStrings(templates)) {
    for (const key of getInterpolationKeys(expr)) {
      const normalized = normalizeInterpolationAliasKey(key);
      if (
        normalized === 'args' ||
        normalized.startsWith('args.') ||
        normalized.startsWith('args[') ||
        normalized.startsWith('args#')
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Evaluate a `@resolveTo` arg value at execute time: interpolate string leaves,
 * preserve number / boolean / null literals, and recurse arrays and objects.
 */
export function evaluateResolveToArgValue(
  value: ResolveToArgValue,
  resolverData: Record<string, any>,
): any {
  if (typeof value === 'string') {
    return stringInterpolator.parse(value, resolverData);
  }
  if (value == null || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(item => evaluateResolveToArgValue(item, resolverData));
  }
  if (typeof value === 'object') {
    const out: Record<string, any> = Object.create(null);
    for (const [k, v] of Object.entries(value)) {
      out[k] = evaluateResolveToArgValue(v, resolverData);
    }
    return out;
  }
  return value;
}
