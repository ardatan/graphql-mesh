import {
  batchFieldPathsFromJsonSelection,
  deepGetPath as deepGetPathShared,
  stableBatchArgsIdentity,
} from '@graphql-mesh/json-selection';
import { parseResolveToResultSegments } from '../write.js';

export { stableBatchArgsIdentity };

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

/** Dot/bracket path walk for resolveTo result / key fields (lodash-style segments). */
export function deepGetPath(obj: any, path: string): any {
  return deepGetPathShared(obj, parseResolveToResultSegments(path));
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
