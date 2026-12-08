import type { GraphQLInterfaceType, GraphQLObjectType } from 'graphql';
import { isInterfaceType, isObjectType } from 'graphql';

export type StripParentType = GraphQLObjectType | GraphQLInterfaceType;

export function isInjectedKey(key: string, keyAliasPrefix: string, typenameAlias: string): boolean {
  return key === typenameAlias || key.startsWith(keyAliasPrefix);
}

/**
 * Keep stitch execution annotations (subschema stamps, local-leaf markers,
 * non-enumerable runtime typename) when cloning a response object for cleanup.
 */
export function copyExecutionAnnotations(
  from: object,
  to: object,
  keyAliasPrefix: string,
  typenameAlias: string,
) {
  for (const sym of Object.getOwnPropertySymbols(from)) {
    const desc = Object.getOwnPropertyDescriptor(from, sym);
    if (desc) {
      Object.defineProperty(to, sym, desc);
    }
  }
  for (const key of Object.getOwnPropertyNames(from)) {
    if (Object.prototype.propertyIsEnumerable.call(from, key)) {
      continue;
    }
    if (isInjectedKey(key, keyAliasPrefix, typenameAlias)) {
      continue;
    }
    const desc = Object.getOwnPropertyDescriptor(from, key);
    if (desc) {
      Object.defineProperty(to, key, desc);
    }
  }
}

export function walkAllPlainObjects(
  value: unknown,
  keyAliasPrefix: string,
  typenameAlias: string,
): unknown {
  if (Array.isArray(value)) {
    return value.map(entry => walkAllPlainObjects(entry, keyAliasPrefix, typenameAlias));
  }
  if (typeof value !== 'object' || value == null) {
    return value;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto != null && proto !== Object.prototype) {
    return value;
  }
  const record = value as Record<string, unknown>;
  const cleaned: Record<string, unknown> = {};
  copyExecutionAnnotations(record, cleaned, keyAliasPrefix, typenameAlias);
  for (const key of Object.keys(record)) {
    if (isInjectedKey(key, keyAliasPrefix, typenameAlias)) {
      continue;
    }
    Object.defineProperty(cleaned, key, {
      value: walkAllPlainObjects(record[key], keyAliasPrefix, typenameAlias),
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return cleaned;
}

export function resolveConcreteTypename(value: unknown, typenameAlias: string): string | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (typeof record[typenameAlias] === 'string') {
    return record[typenameAlias] as string;
  }
  if (typeof record.__typename === 'string') {
    return record.__typename;
  }
  return undefined;
}

export function asStripParent(type: unknown): StripParentType | null {
  if (type && (isObjectType(type) || isInterfaceType(type))) {
    return type as StripParentType;
  }
  return null;
}
