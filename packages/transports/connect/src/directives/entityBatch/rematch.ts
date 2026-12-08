import {
  getNamedType,
  isObjectType,
  type GraphQLObjectType,
  type GraphQLOutputType,
} from 'graphql';
import {
  deepGetPath,
  stableBatchArgsIdentity,
  stableIdLikeBatchIdentity,
} from '@graphql-mesh/json-selection';

/** Key paths whose leaf GraphQL type is `ID` (unwrap NonNull/List). */
export function collectIdKeyPaths(
  entityType: GraphQLObjectType,
  keyPaths: readonly string[],
): ReadonlySet<string> {
  const out = new Set<string>();
  for (const path of keyPaths) {
    if (keyPathLeafIsGraphQLId(entityType, path)) {
      out.add(path);
    }
  }
  return out;
}

function keyPathLeafIsGraphQLId(type: GraphQLObjectType, path: string): boolean {
  const parts = path.split('.').filter(Boolean);
  if (!parts.length) {
    return false;
  }
  let current: GraphQLOutputType = type;
  for (const part of parts) {
    const named = getNamedType(current);
    if (!isObjectType(named)) {
      return false;
    }
    const field = named.getFields()[part];
    if (!field) {
      return false;
    }
    current = field.type;
  }
  return getNamedType(current).name === 'ID';
}

/** Composite identity for entity-batch rematch (order-independent). */
export function entityBatchIdentityKey(
  value: unknown,
  keyPaths: readonly string[],
  idKeyPaths?: ReadonlySet<string>,
): string | undefined {
  if (!keyPaths.length) {
    return undefined;
  }
  const parts: string[] = [];
  for (const path of keyPaths) {
    const v = deepGetPath(value, path);
    if (v === undefined || v === null) {
      return undefined;
    }
    // Normalize 1/"1" only for GraphQL ID leaves; other scalars stay type-distinct.
    // When `idKeyPaths` is omitted (legacy callers), keep ID-like for every path.
    const identity =
      idKeyPaths == null || idKeyPaths.has(path)
        ? stableIdLikeBatchIdentity(v)
        : stableBatchArgsIdentity(v);
    parts.push(`${path}=${identity}`);
  }
  return parts.join('|');
}

/**
 * Match a batch `selection` list to requested entity references by key fields.
 * Missing keys yield `null` (nullable entity slot). Multiple response rows for
 * the same key consume in order; a single row is reused for duplicate refs.
 */
export function rematchEntityBatchResults(
  representations: readonly Record<string, any>[],
  selectedRows: unknown,
  keyPaths: readonly string[],
  idKeyPaths?: ReadonlySet<string>,
): Array<Record<string, any> | null> {
  const rows = Array.isArray(selectedRows) ? selectedRows : [];
  if (!keyPaths.length) {
    // No extractable keys: preserve request order by index when lengths match;
    // otherwise null-pad / truncate to representation count.
    return representations.map((_, i) => {
      const row = rows[i];
      return row != null && typeof row === 'object' && !Array.isArray(row)
        ? (row as Record<string, any>)
        : null;
    });
  }

  const buckets = new Map<string, Array<Record<string, any>>>();
  for (const row of rows) {
    if (row == null || typeof row !== 'object' || Array.isArray(row)) {
      continue;
    }
    const key = entityBatchIdentityKey(row, keyPaths, idKeyPaths);
    if (key == null) {
      continue;
    }
    const list = buckets.get(key);
    if (list) {
      list.push(row as Record<string, any>);
    } else {
      buckets.set(key, [row as Record<string, any>]);
    }
  }

  return representations.map(ref => {
    const key = entityBatchIdentityKey(ref, keyPaths, idKeyPaths);
    if (key == null) {
      return null;
    }
    const list = buckets.get(key);
    if (!list?.length) {
      return null;
    }
    // One row for a key: reuse for every duplicate stub (Connectors entity fill).
    // Several rows: assign in response order.
    if (list.length === 1) {
      return list[0];
    }
    return list.shift() ?? null;
  });
}
