import { isDangerousObjectKey } from '@graphql-tools/utils';
import { batchFieldPathsFromJsonSelection } from '../../../plan/resolveTo/jsonSelection/index.js';
import { parseResolveToResultSegments } from '../write.js';

/**
 * Peel `$.rows { … }` / `$root.rows { … }` envelope selections so valueKeyField
 * can read keys from each row before the body mapping renames or drops them.
 */
export function peelJsonResultSelectionListEnvelope(
  raw: unknown,
  resultSelection: string,
): { rows: any[]; body: string } | undefined {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const sel = resultSelection.trim();
  const match =
    /^\$\.([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)\s*\{([\s\S]*)\}\s*$/.exec(sel) ||
    /^\$root\.([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)\s*\{([\s\S]*)\}\s*$/.exec(sel);
  if (!match) {
    return undefined;
  }
  const list = deepGetPath(raw, match[1]!);
  if (!Array.isArray(list)) {
    return undefined;
  }
  return { rows: list, body: match[2]!.trim() };
}

export function deepGetPath(obj: any, path: string): any {
  // Same dot/bracket segments as plan-time valueKeyField / result path parsing.
  const parts = parseResolveToResultSegments(path);
  let cur: any = obj;
  for (const seg of parts) {
    // Reject `__proto__` / `constructor` / `prototype` (CodeQL / pollution).
    if (cur == null || isDangerousObjectKey(seg)) {
      return undefined;
    }
    // Numeric segments index arrays; otherwise property access.
    if (Array.isArray(cur) && /^\d+$/.test(seg)) {
      cur = cur[Number(seg)];
    } else {
      cur = cur[seg];
    }
  }
  return cur;
}

/** Clone plain args without JSON round-trip (preserves BigInt / Date / custom scalars). */
export function clonePlainBatchArgs(value: any): any {
  if (value == null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    // Index walk + own length so Proxies that project parent `map`/`length`
    // (e.g. stitch `$batch` retained in mapped args) do not break cloning.
    const desc = Object.getOwnPropertyDescriptor(value, 'length');
    const n = desc && typeof desc.value === 'number' ? desc.value : 0;
    const out: any[] = new Array(n);
    for (let i = 0; i < n; i++) {
      out[i] = clonePlainBatchArgs(value[i]);
    }
    return out;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return value;
  }
  const out: { [k: string]: any } = Object.create(null);
  for (const key of Object.keys(value as object)) {
    out[key] = clonePlainBatchArgs((value as { [k: string]: any })[key]);
  }
  return out;
}

/**
 * Dedupe identity for JSON `$batch` parents: every `$batch.path` field the
 * selection reads, so parents that share the join key but differ on another
 * mapped field (e.g. locale) stay separate through args mapping and fan-out.
 */
export function jsonBatchParentIdentity(
  keySource: Record<string, any>,
  keyField: string | undefined,
  sourceArgsJsonSelection: string | undefined,
): unknown {
  const paths = batchFieldPathsFromJsonSelection(sourceArgsJsonSelection);
  if (paths.length > 1) {
    const parts: Record<string, unknown> = Object.create(null);
    for (const path of paths) {
      parts[path] = deepGetPath(keySource, path);
    }
    return parts;
  }
  if (paths.length === 1) {
    return deepGetPath(keySource, paths[0]!);
  }
  return keyField ? deepGetPath(keySource, keyField) : keySource;
}

/** Stable group key for evaluated extra args without requiring lossless JSON. */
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
