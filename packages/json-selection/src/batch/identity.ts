/**
 * Stable string identity for batch keys / group maps without requiring lossless
 * JSON (bigint + Date + sorted object keys).
 * Does not coerce string/number (Stitch extra-arg grouping must keep them distinct).
 */
export function stableBatchArgsIdentity(value: unknown): string {
  return JSON.stringify(value, (_key, v) => {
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

/**
 * Identity for GraphQL `ID`-like key leaves: finite numbers and decimal-looking
 * strings share one token (`1` / `"1"`), without colliding with arbitrary strings
 * such as `"\\0id:1"`. Use only for entity-batch rematch key paths, not Stitch args.
 */
export function stableIdLikeBatchIdentity(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return `\0idnum:${String(value)}`;
  }
  if (typeof value === 'string' && /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(value)) {
    return `\0idnum:${value}`;
  }
  return stableBatchArgsIdentity(value);
}
