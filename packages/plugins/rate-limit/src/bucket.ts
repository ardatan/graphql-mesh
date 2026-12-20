import parseDuration from 'parse-duration';
import { hashSHA256 } from '@graphql-mesh/hash-sha256';
import type { KeyValueCache } from '@graphql-mesh/types';
import { handleMaybePromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import { atomicConsumeDetailed, isRedisCacheBackend, refundRedisCharge } from './redis-atomic.js';

export type RateLimitChargeReceipt = {
  cacheKey: string;
  bucket: string;
  windowMs: number;
  timestamp: number;
  cost: number;
  members?: string[];
  idempotencyKey?: string;
  pendingId?: string;
  refundFailed?: boolean;
};

export type RateLimitCheckOptions = {
  message?: string;
  window?: string;
  max?: number;
  identityArgs?: readonly string[];
  arrayLengthField?: string;
  readOnly?: boolean;
  uncountRejected?: boolean;
  onCharge?: (receipt: RateLimitChargeReceipt) => void;
  // GraphQL execution context that owns this request's pending receipts.
  executionContext?: unknown;
};

export type RateLimitLimiter = RateLimitCheckFn & {
  refund: (receipt: RateLimitChargeReceipt) => Promise<void>;
  releasePending: (receipts: readonly RateLimitChargeReceipt[]) => Promise<void>;
  refreshPending: (receipts: readonly RateLimitChargeReceipt[]) => Promise<void>;
};

export type RateLimitCheckFn = (
  fieldName: string,
  params: { args: Record<string, unknown>; context: string },
  options: RateLimitCheckOptions,
) => MaybePromise<string | undefined>;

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
async function getBucketCacheKey(
  contextIdentity: string,
  fieldIdentity: string,
  windowMs: number,
): Promise<string> {
  const hash = await identityHash(contextIdentity, fieldIdentity, windowMs);
  return `rate-limit:sha256:{${hash}}`;
}

function refundCacheKey(key: string): string {
  return `${key}:refunds`;
}

function applyRefundTombstones(timestamps: number[], tombstones: number[]): number[] {
  const remaining = [...tombstones];
  return timestamps.filter(stamp => {
    const index = remaining.indexOf(stamp);
    if (index === -1) {
      return true;
    }
    remaining.splice(index, 1);
    return false;
  });
}

/** Portable admit via KeyValueCache get/set timestamp arrays. */
function consumeViaGetSet(
  cache: KeyValueCache,
  key: string,
  options: {
    windowMs: number;
    max: number;
    cost: number;
    readOnly?: boolean;
    uncountRejected?: boolean;
    timestamp: number;
  },
): MaybePromise<boolean> {
  return handleMaybePromise(
    () => cache.get(key) as MaybePromise<number[] | undefined>,
    accessTimestamps =>
      handleMaybePromise(
        () => cache.get(refundCacheKey(key)) as MaybePromise<number[] | undefined>,
        tombstones => {
          const activeRefunds = (tombstones ?? []).filter(
            stamp => stamp + options.windowMs > options.timestamp,
          );
          const filtered = applyRefundTombstones(
            (accessTimestamps ?? []).filter(t => t + options.windowMs > options.timestamp),
            activeRefunds,
          );
          const limitReached = filtered.length + options.cost > options.max;
          const toStore = [
            ...filtered,
            ...(!options.uncountRejected || !limitReached
              ? Array.from({ length: options.cost }, () => options.timestamp)
              : []),
          ];
          return handleMaybePromise(
            () =>
              options.readOnly
                ? undefined
                : cache.set(key, toStore, { ttl: options.windowMs / 1000 }),
            () =>
              handleMaybePromise(
                () =>
                  options.readOnly || activeRefunds.length === 0
                    ? undefined
                    : cache.set(refundCacheKey(key), [], { ttl: options.windowMs / 1000 }),
                () => !limitReached,
              ),
          );
        },
      ),
  );
}

/**
 * Mesh-owned limiter: RedisCache gets atomic Lua via the plugin adapter;
 * every other KeyValueCache uses get/set (+ pendingBuckets serialization).
 */
const PENDING_LEASE_MS = 60_000;

function pendingCacheKey(cacheKey: string, pendingId: string): string {
  return `${cacheKey}:pending:${pendingId}`;
}

export function createRateLimiter(
  cache: KeyValueCache,
  getStore?: (context: unknown) => { pendingReceipts: RateLimitChargeReceipt[] } | undefined,
): RateLimitLimiter {
  const pendingBuckets = new Map<string, Promise<string | undefined>>();
  // One duck-type: Redis needs Lua for cross-instance atomicity; get/set over-admits there.
  const useRedis = isRedisCacheBackend(cache);

  function enqueue<T>(bucket: string, run: () => Promise<T>): Promise<T> {
    const previous = pendingBuckets.get(bucket) ?? Promise.resolve(undefined);
    const current = previous.catch(() => undefined).then(run);
    const settled = current.then(
      () => undefined,
      () => undefined,
    );
    pendingBuckets.set(bucket, settled);
    return current.finally(() => {
      if (pendingBuckets.get(bucket) === settled) {
        pendingBuckets.delete(bucket);
      }
    });
  }

  const runCheck: RateLimitCheckFn = (fieldName, params, options) => {
    const windowMs = parseWindowMs(options.window);
    const identityArgs = options.identityArgs ?? [];
    const fieldIdentity = getFieldIdentity(fieldName, identityArgs, params.args);
    const contextIdentity = String(params.context);
    const rawMax = options.max;
    const maxCalls = rawMax == null ? 5 : Number(rawMax);
    if (!Number.isFinite(maxCalls) || maxCalls < 0) {
      throw new Error(
        `Rate limit max must be a finite non-negative number (got ${String(rawMax)})`,
      );
    }
    const callCount = rateLimitCallCost(params.args, options.arrayLengthField);
    const timestamp = Date.now();
    const limitedMessage = options.message || `You are trying to access '${fieldName}' too often`;
    const bucket = getBucketKey(
      fieldName,
      params.context,
      params.args,
      options.identityArgs,
      windowMs,
    );

    const rememberCharge = async (receipt: RateLimitChargeReceipt) => {
      const pendingId = `${receipt.timestamp}-${Math.random().toString(16).slice(2)}`;
      receipt.pendingId = pendingId;
      try {
        await cache.set(
          pendingCacheKey(receipt.cacheKey, pendingId),
          { receipt, expiresAt: Date.now() + PENDING_LEASE_MS },
          { ttl: Math.max(receipt.windowMs / 1000, PENDING_LEASE_MS / 1000) },
        );
      } catch {
        // The debit already landed. Keep the receipt so this invocation can
        // still refund it if a later ceiling fails.
        receipt.pendingId = undefined;
      }
      getStore?.(options.executionContext)?.pendingReceipts.push(receipt);
      options.onCharge?.(receipt);
    };

    const refundReceipt = async (receipt: RateLimitChargeReceipt) => {
      if (useRedis && receipt.members && receipt.idempotencyKey) {
        await refundRedisCharge(cache, receipt.cacheKey, receipt.members, receipt.idempotencyKey);
      } else {
        const refundKey = refundCacheKey(receipt.cacheKey);
        let lastError: unknown;
        let wrote = false;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const stored = ((await cache.get(refundKey)) as number[] | undefined) ?? [];
            const next = [
              ...stored,
              ...Array.from({ length: receipt.cost }, () => receipt.timestamp),
            ];
            await cache.set(refundKey, next, { ttl: receipt.windowMs / 1000 });
            wrote = true;
            break;
          } catch (error) {
            lastError = error;
          }
        }
        if (!wrote) {
          throw lastError;
        }
      }
      if (receipt.pendingId) {
        await cache.delete(pendingCacheKey(receipt.cacheKey, receipt.pendingId));
      }
    };

    const recoverExpired = async (key: string) => {
      const keys = await cache.getKeysByPrefix(`${key}:pending:`);
      for (const pendingKey of keys) {
        const stored = (await cache.get(pendingKey)) as
          | { receipt?: RateLimitChargeReceipt; expiresAt?: number }
          | undefined;
        if (!stored?.receipt || (stored.expiresAt ?? 0) > Date.now()) {
          continue;
        }
        // Claim the record before refunding so a later request does not
        // apply the same tombstone twice. Restore it if the refund fails.
        await cache.delete(pendingKey);
        try {
          await refundReceipt(stored.receipt);
        } catch (error) {
          await cache.set(pendingKey, stored, {
            ttl: Math.max(stored.receipt.windowMs / 1000, PENDING_LEASE_MS / 1000),
          });
          throw error;
        }
      }
    };

    const admit = (): MaybePromise<boolean> => {
      return handleMaybePromise(
        () => getBucketCacheKey(contextIdentity, fieldIdentity, windowMs),
        key => {
          return handleMaybePromise(
            // Recover before the consuming check. A refused write must not
            // record a rejection for capacity that an expired debit still holds.
            () => recoverExpired(key),
            () => admitAfterRecovery(key),
          );
        },
      );
    };

    const admitAfterRecovery = (key: string): MaybePromise<boolean> => {
          if (useRedis) {
            return handleMaybePromise(
              () =>
                atomicConsumeDetailed(cache, {
                  key,
                  windowMs,
                  max: maxCalls,
                  cost: callCount,
                  uncountRejected: options.uncountRejected,
                  readOnly: options.readOnly,
                  timestamp,
                }),
              result => {
                if (result.admitted && !options.readOnly) {
                  return handleMaybePromise(
                    () =>
                      rememberCharge({
                        cacheKey: key,
                        bucket,
                        windowMs,
                        timestamp,
                        cost: callCount,
                        members: result.members,
                        idempotencyKey: result.idempotencyKey,
                      }),
                    () => true,
                  );
                }
                return result.admitted;
              },
            );
          }
          return handleMaybePromise(
            () =>
              consumeViaGetSet(cache, key, {
                windowMs,
                max: maxCalls,
                cost: callCount,
                readOnly: options.readOnly,
                uncountRejected: options.uncountRejected,
                timestamp,
              }),
            admitted => {
              if (admitted && !options.readOnly) {
                return handleMaybePromise(
                  () =>
                    rememberCharge({
                      cacheKey: key,
                      bucket,
                      windowMs,
                      timestamp,
                      cost: callCount,
                    }),
                  () => true,
                );
              }
              return admitted;
            },
          );
    };

    return handleMaybePromise(admit, admitted => (admitted ? undefined : limitedMessage));
  };

  const checkRateLimit = ((fieldName, params, options) => {
    // Queue on parsed ms (same as cache hash), not the raw window string, so
    // "1m" and "60000ms" serialize through one pending promise for get/set.
    const windowMs = parseWindowMs(options.window);
    const bucket = getBucketKey(
      fieldName,
      params.context,
      params.args,
      options.identityArgs,
      windowMs,
    );
    return enqueue(bucket, () => Promise.resolve(runCheck(fieldName, params, options)));
  }) as RateLimitLimiter;

  const refundReceipt = async (receipt: RateLimitChargeReceipt) => {
    if (useRedis && receipt.members && receipt.idempotencyKey) {
      await refundRedisCharge(cache, receipt.cacheKey, receipt.members, receipt.idempotencyKey);
    } else {
      // Record the refund beside the bucket. Rewriting the timestamp array
      // can drop a peer replica's admission that landed after this read.
      const refundKey = refundCacheKey(receipt.cacheKey);
      let lastError: unknown;
      let wrote = false;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const stored = ((await cache.get(refundKey)) as number[] | undefined) ?? [];
          const next = [
            ...stored,
            ...Array.from({ length: receipt.cost }, () => receipt.timestamp),
          ];
          await cache.set(refundKey, next, { ttl: receipt.windowMs / 1000 });
          wrote = true;
          break;
        } catch (error) {
          lastError = error;
        }
      }
      if (!wrote) {
        throw lastError;
      }
    }
    if (receipt.pendingId) {
      await cache.delete(pendingCacheKey(receipt.cacheKey, receipt.pendingId));
    }
  };

  checkRateLimit.refund = receipt => enqueue(receipt.bucket, () => refundReceipt(receipt));

  checkRateLimit.releasePending = async receipts => {
    for (const receipt of receipts) {
      // A failed refund stays recoverable. Deleting its record would leave
      // the abandoned debit in the bucket until the window expires.
      if (receipt.pendingId && !receipt.refundFailed) {
        await cache.delete(pendingCacheKey(receipt.cacheKey, receipt.pendingId));
      }
    }
  };

  checkRateLimit.refreshPending = async receipts => {
    for (const receipt of receipts) {
      if (!receipt.pendingId) {
        continue;
      }
      await cache.set(
        pendingCacheKey(receipt.cacheKey, receipt.pendingId),
        { receipt, expiresAt: Date.now() + PENDING_LEASE_MS },
        { ttl: Math.max(receipt.windowMs / 1000, PENDING_LEASE_MS / 1000) },
      );
    }
  };

  return checkRateLimit;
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
