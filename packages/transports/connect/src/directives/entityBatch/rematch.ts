function readPath(obj: unknown, path: string): unknown {
  if (obj == null || typeof obj !== 'object') {
    return undefined;
  }
  let cur: any = obj;
  for (const segment of path.split('.')) {
    if (cur == null || typeof cur !== 'object') {
      return undefined;
    }
    cur = cur[segment];
  }
  return cur;
}

function stableKeyPart(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (value === undefined) {
    return 'undefined';
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Composite identity for entity-batch rematch (order-independent). */
export function entityBatchIdentityKey(
  value: unknown,
  keyPaths: readonly string[],
): string | undefined {
  if (!keyPaths.length) {
    return undefined;
  }
  const parts: string[] = [];
  for (const path of keyPaths) {
    const v = readPath(value, path);
    if (v === undefined || v === null) {
      return undefined;
    }
    parts.push(`${path}=${stableKeyPart(v)}`);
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
    const key = entityBatchIdentityKey(row, keyPaths);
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
    const key = entityBatchIdentityKey(ref, keyPaths);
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
