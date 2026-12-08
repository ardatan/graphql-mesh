import { isDangerousObjectKey } from '@graphql-tools/utils';

/**
 * Read a dotted (or pre-split) path from a value. Rejects `__proto__` /
 * `constructor` / `prototype`. Numeric segments index arrays.
 *
 * String paths use simple `.` splits (Connect `$batch` key paths). Callers that
 * need bracket/quoted segments (stitch `result` paths) should pre-split and
 * pass `readonly string[]`.
 */
export function deepGetPath(obj: unknown, path: string | readonly string[]): unknown {
  const parts = typeof path === 'string' ? (path.length ? path.split('.') : []) : path;
  let cur: any = obj;
  for (const seg of parts) {
    if (cur == null || isDangerousObjectKey(seg)) {
      return undefined;
    }
    if (Array.isArray(cur) && /^\d+$/.test(seg)) {
      cur = cur[Number(seg)];
    } else {
      cur = cur[seg];
    }
  }
  return cur;
}
