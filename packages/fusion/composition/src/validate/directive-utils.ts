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

/** `@link(as:)` namespace without a leading `@`, or `undefined` when absent. */
export function getLinkAsNamespace(linkArgs: Record<string, unknown>): string | undefined {
  const as = linkArgs.as;
  if (typeof as !== 'string' || as.length === 0) {
    return undefined;
  }
  return as.startsWith('@') ? as.slice(1) : as;
}

/** Apollo Federation `@link` namespaced form, e.g. `mesh` + `hoist` → `mesh__hoist`. */
export function namespacedDirectiveName(namespace: string, bareName: string): string {
  const bare = bareName.startsWith('@') ? bareName.slice(1) : bareName;
  return `${namespace}__${bare}`;
}

/** Collect local names for the given canonical imports from a `@link` import list. */
export function collectImportedLocalNames(
  importList: unknown,
  canonicalNames: readonly string[],
  into: Set<string>,
): void {
  for (const entry of asArray(importList)) {
    for (const canonical of canonicalNames) {
      const local = getImportedLocalNameFor(entry, canonical);
      if (local) {
        into.add(local);
      }
    }
  }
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
