import parseDuration from 'parse-duration';
import { hashSHA256 } from '@graphql-mesh/hash-sha256';

/**
 * Resolve lodash-style paths for identityArgs: `a.b`, `items[0].id`, `input["id"]`.
 * Matches former `@envelop/rate-limiter` lookup.
 */
function tokenizePath(path: string): string[] {
  const parts: string[] = [];
  let i = 0;
  while (i < path.length) {
    if (path[i] === '.') {
      i += 1;
      continue;
    }
    if (path[i] === '[') {
      i += 1;
      if (path[i] === '"' || path[i] === "'") {
        const quote = path[i];
        i += 1;
        let key = '';
        while (i < path.length && path[i] !== quote) {
          if (path[i] === '\\' && i + 1 < path.length) {
            i += 1;
          }
          key += path[i];
          i += 1;
        }
        if (path[i] === quote) {
          i += 1;
        }
        if (path[i] === ']') {
          i += 1;
        }
        parts.push(key);
        continue;
      }
      let index = '';
      while (i < path.length && path[i] !== ']') {
        index += path[i];
        i += 1;
      }
      if (path[i] === ']') {
        i += 1;
      }
      parts.push(index);
      continue;
    }
    let segment = '';
    while (i < path.length && path[i] !== '.' && path[i] !== '[') {
      segment += path[i];
      i += 1;
    }
    if (segment) {
      parts.push(segment);
    }
  }
  return parts;
}

export function getPath(obj: Record<string, unknown>, path: string): unknown {
  let cur: unknown = obj;
  for (const part of tokenizePath(path)) {
    if (cur == null || typeof cur !== 'object') {
      return undefined;
    }
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/** Field identity segment (argument values when `identityArgs` is set). */
/** Cost for `arrayLengthField`, including dotted paths such as `input.ids`. */
export function rateLimitCallCost(
  args: Record<string, unknown>,
  arrayLengthField?: string,
): number {
  if (!arrayLengthField) {
    return 1;
  }
  const value = getPath(args, arrayLengthField) as { length?: unknown } | null | undefined;
  return (typeof value?.length === 'number' ? value.length : 0) || 1;
}

export function getFieldIdentity(
  fieldName: string,
  identityArgs: readonly string[],
  resolveArgs: Record<string, unknown>,
): string {
  const argsKey = identityArgs.map(arg => getPath(resolveArgs, arg));
  return [fieldName, ...argsKey].join(':');
}

export function getBucketKey(
  fieldName: string,
  identifier: string,
  args: Record<string, unknown>,
  identityArgs?: readonly string[] | null,
  /** Parsed window ms so equivalent spellings share one pending queue. */
  windowMs?: number | null,
) {
  // Include window so different retention policies never share one history.
  return JSON.stringify([
    identifier,
    getFieldIdentity(fieldName, identityArgs ?? [], args),
    windowMs ?? 0,
  ]);
}

async function identityHash(
  contextIdentity: string,
  fieldIdentity: string,
  windowMs: number,
): Promise<string> {
  return hashSHA256(JSON.stringify([contextIdentity, fieldIdentity, windowMs]));
}

/**
 * Cache key for Redis Lua (sorted set) and get/set (JSON timestamps).
 * `{hash}` keeps the zset and `:idemp:` keys on one Redis Cluster slot.
 */
export async function getBucketCacheKey(
  contextIdentity: string,
  fieldIdentity: string,
  windowMs: number,
): Promise<string> {
  const hash = await identityHash(contextIdentity, fieldIdentity, windowMs);
  return `rate-limit:sha256:{${hash}}`;
}

/**
 * ISO-8601 duration (`P…` / `P…T…`). Months ≈ 30d, years ≈ 365d.
 * Fractional components allowed (`P0.5M`). Never fall through to `parse-duration`
 * for `P…` strings — that library reads `M` as minutes (`P0.5M` → 30s).
 */
/** Max window ms Redis `PEXPIRE` / JS safe integers can represent. */
const MAX_WINDOW_MS = Number.MAX_SAFE_INTEGER;

function parseIso8601PeriodMs(input: string): number | undefined {
  if (!/^P/i.test(input)) {
    return undefined;
  }
  // When `T` is present, require at least one time component (`P1DT` is invalid).
  const match = input.match(
    /^P(?:(\d+(?:\.\d+)?)Y)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?=\d)(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i,
  );
  if (!match) {
    return undefined;
  }
  const [, years, months, weeks, days, hours, minutes, seconds] = match;
  if (![years, months, weeks, days, hours, minutes, seconds].some(Boolean)) {
    return undefined;
  }
  const ms =
    (Number(years) || 0) * 365 * 86_400_000 +
    (Number(months) || 0) * 30 * 86_400_000 +
    (Number(weeks) || 0) * 7 * 86_400_000 +
    (Number(days) || 0) * 86_400_000 +
    (Number(hours) || 0) * 3_600_000 +
    (Number(minutes) || 0) * 60_000 +
    (Number(seconds) || 0) * 1_000;
  return Number.isFinite(ms) && ms > 0 && ms <= MAX_WINDOW_MS ? ms : undefined;
}

/**
 * Mesh `@rateLimit(window:)` grammar: parse-duration (units, compounds, clock)
 * plus ISO-8601 periods. Whole positive milliseconds only.
 */
export function parseWindowMs(window: string | undefined): number {
  if (!window) {
    return 60_000;
  }
  const trimmed = window.trim();
  if (!trimmed || trimmed.length > 100) {
    return 60_000;
  }
  // `P…` is ISO-only: never hand off to parse-duration (wrong unit for M/D).
  if (/^P/i.test(trimmed)) {
    const isoMs = parseIso8601PeriodMs(trimmed);
    if (isoMs != null) {
      return Math.max(1, Math.round(isoMs));
    }
    return 60_000;
  }
  // Legacy Envelop/`ms` alias: parse-duration knows `ms` but not `msec`.
  const forParse = trimmed.replace(/msec\b/gi, 'ms');
  const parsed = parseDuration(forParse);
  if (typeof parsed === 'number' && Number.isFinite(parsed) && parsed > 0) {
    const rounded = Math.max(1, Math.round(parsed));
    return rounded <= MAX_WINDOW_MS ? rounded : 60_000;
  }
  const asNumber = Number(trimmed);
  if (Number.isFinite(asNumber) && asNumber > 0) {
    const rounded = Math.max(1, Math.round(asNumber));
    return rounded <= MAX_WINDOW_MS ? rounded : 60_000;
  }
  return 60_000;
}
