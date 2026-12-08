/**
 * Stable string identity for batch keys / group maps without requiring lossless
 * JSON (bigint + Date + sorted object keys).
 * String and number scalars that share the same decimal text (`1` / `"1"`) share
 * an identity so GraphQL `ID` reps rematch numeric JSON rows; booleans stay distinct.
 */
export function stableBatchArgsIdentity(value: unknown): string {
  return JSON.stringify(normalizeIdentityValue(value), (_key, v) => {
    if (typeof v === 'bigint') {
      return `\0bigint:${v}`;
    }
    if (v instanceof Date) {
      return `\0date:${v.toISOString()}`;
    }
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const record = v as Record<string, unknown>;
      const sorted: Record<string, unknown> = Object.create(null);
      for (const k of Object.keys(record).sort()) {
        sorted[k] = record[k];
      }
      return sorted;
    }
    return v;
  });
}

function normalizeIdentityValue(value: unknown): unknown {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return `\0id:${String(value)}`;
  }
  if (typeof value === 'string' && /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(value)) {
    return `\0id:${value}`;
  }
  if (Array.isArray(value)) {
    return value.map(normalizeIdentityValue);
  }
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = Object.create(null);
    for (const k of Object.keys(record)) {
      out[k] = normalizeIdentityValue(record[k]);
    }
    return out;
  }
  return value;
}
