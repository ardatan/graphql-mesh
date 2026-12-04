import { Kind, type ConstDirectiveNode, type ConstValueNode } from 'graphql';

export function asArray<T>(value: T | T[] | null | undefined): T[] {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

export function getImportedDirectiveName(entry: unknown): string | null {
  if (typeof entry === 'string') {
    return entry.startsWith('@') ? entry.slice(1) : entry;
  }
  if (entry && typeof entry === 'object' && 'name' in entry) {
    const name = (entry as { name?: unknown }).name;
    if (typeof name === 'string') {
      return name.startsWith('@') ? name.slice(1) : name;
    }
  }
  return null;
}

export function getImportedLocalNameFor(entry: unknown, canonicalName: string): string | undefined {
  const bareCanonical = canonicalName.startsWith('@') ? canonicalName.slice(1) : canonicalName;
  if (typeof entry === 'string' && entry === canonicalName) {
    return bareCanonical;
  }
  if (entry && typeof entry === 'object' && 'name' in entry) {
    const { name, as } = entry as { name?: unknown; as?: unknown };
    if (name !== canonicalName) {
      return undefined;
    }
    if (typeof as === 'string' && as.length > 0) {
      return as.startsWith('@') ? as.slice(1) : as;
    }
    return bareCanonical;
  }
  return undefined;
}

export function constDirectiveArgsToJs(directive: ConstDirectiveNode): Record<string, unknown> {
  const out: Record<string, unknown> = Object.create(null);
  for (const arg of directive.arguments || []) {
    out[arg.name.value] = constValueToJs(arg.value);
  }
  return out;
}

function constValueToJs(value: ConstValueNode): unknown {
  switch (value.kind) {
    case Kind.STRING:
    case Kind.BOOLEAN:
    case Kind.ENUM:
      return value.value;
    case Kind.INT:
      return parseInt(value.value, 10);
    case Kind.FLOAT:
      return parseFloat(value.value);
    case Kind.NULL:
      return null;
    case Kind.LIST:
      return value.values.map(constValueToJs);
    case Kind.OBJECT: {
      const obj: Record<string, unknown> = Object.create(null);
      for (const field of value.fields) {
        obj[field.name.value] = constValueToJs(field.value);
      }
      return obj;
    }
    default:
      return undefined;
  }
}
