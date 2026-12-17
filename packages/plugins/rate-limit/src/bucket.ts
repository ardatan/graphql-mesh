import parseDuration from 'parse-duration';
import { hashSHA256 } from '@graphql-mesh/hash-sha256';
import { isKeyValueCacheSlidingWindow, type KeyValueCache } from '@graphql-mesh/types';
import { handleMaybePromise, type MaybePromise } from '@whatwg-node/promise-helpers';

export type RateLimitCheckOptions = {
  message?: string;
  window?: string;
  max?: number;
  identityArgs?: readonly string[];
  arrayLengthField?: string;
  readOnly?: boolean;
  uncountRejected?: boolean;
};

export type RateLimitCheckFn = (
  fieldName: string,
  params: { args: Record<string, unknown>; context: string },
  options: RateLimitCheckOptions,
) => MaybePromise<string | undefined>;

function getPath(obj: Record<string, unknown>, path: string): unknown {
  if (!path.includes('.')) {
    return obj[path];
  }
  let cur: unknown = obj;
  for (const part of path.split('.')) {
    if (cur == null || typeof cur !== 'object') {
      return undefined;
    }
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/** Field identity segment (argument values when `identityArgs` is set). */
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
) {
  return JSON.stringify([identifier, getFieldIdentity(fieldName, identityArgs ?? [], args)]);
}

async function identityHash(contextIdentity: string, fieldIdentity: string): Promise<string> {
  return hashSHA256(JSON.stringify([contextIdentity, fieldIdentity]));
}

/** Legacy JSON timestamp-array keys (get/set path and cutover reads). */
async function getLegacyCacheKey(contextIdentity: string, fieldIdentity: string): Promise<string> {
  return `rate-limit:sha256:${await identityHash(contextIdentity, fieldIdentity)}`;
}

/** Sorted-set keys for atomic Redis consume. */
async function getAtomicCacheKey(contextIdentity: string, fieldIdentity: string): Promise<string> {
  return `rate-limit:zset:sha256:${await identityHash(contextIdentity, fieldIdentity)}`;
}

function countUnexpiredTimestamps(timestamps: number[] | undefined, windowMs: number, now: number) {
  if (!timestamps?.length) {
    return 0;
  }
  return timestamps.filter(t => t + windowMs > now).length;
}

/**
 * Non-Redis (or caches without sliding-window) admit via get/set timestamp arrays.
 */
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
    accessTimestamps => {
      const filtered = (accessTimestamps ?? []).filter(
        t => t + options.windowMs > options.timestamp,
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
          options.readOnly ? undefined : cache.set(key, toStore, { ttl: options.windowMs / 1000 }),
        () => !limitReached,
      );
    },
  );
}

/**
 * Mesh owns window parsing (`parse-duration`) and talks to the cache API directly
 * (sliding-window when available, else get/set). No envelop Store.
 */
export function createRateLimiter(cache: KeyValueCache): RateLimitCheckFn {
  const pendingBuckets = new Map<string, Promise<string | undefined>>();
  const hasSlidingWindow = isKeyValueCacheSlidingWindow(cache);

  const runCheck: RateLimitCheckFn = (fieldName, params, options) => {
    const windowMs = parseWindowMs(options.window);
    const identityArgs = options.identityArgs ?? [];
    const fieldIdentity = getFieldIdentity(fieldName, identityArgs, params.args);
    const contextIdentity = String(params.context);
    const maxCalls = Number(options.max) || 5;
    const callCount =
      (options.arrayLengthField &&
        (getPath(params.args, options.arrayLengthField) as { length?: number } | undefined)
          ?.length) ||
      1;
    const timestamp = Date.now();
    const limitedMessage = options.message || `You are trying to access '${fieldName}' too often`;

    const admit = (): MaybePromise<boolean> => {
      if (hasSlidingWindow) {
        return handleMaybePromise(
          () => getLegacyCacheKey(contextIdentity, fieldIdentity),
          legacyKey =>
            handleMaybePromise(
              () => cache.get(legacyKey) as MaybePromise<number[] | undefined>,
              legacyTimestamps => {
                // Honor unexpired legacy JSON quota so cutover does not double-admit.
                const legacyCount = countUnexpiredTimestamps(legacyTimestamps, windowMs, timestamp);
                const remaining = maxCalls - legacyCount;
                if (remaining <= 0) {
                  return false;
                }
                return handleMaybePromise(
                  () => getAtomicCacheKey(contextIdentity, fieldIdentity),
                  key =>
                    cache.consumeSlidingWindow({
                      key,
                      windowMs,
                      max: remaining,
                      cost: callCount,
                      uncountRejected: options.uncountRejected,
                      readOnly: options.readOnly,
                      timestamp,
                    }),
                );
              },
            ),
        );
      }
      return handleMaybePromise(
        () => getLegacyCacheKey(contextIdentity, fieldIdentity),
        key =>
          consumeViaGetSet(cache, key, {
            windowMs,
            max: maxCalls,
            cost: callCount,
            readOnly: options.readOnly,
            uncountRejected: options.uncountRejected,
            timestamp,
          }),
      );
    };

    return handleMaybePromise(admit, admitted => (admitted ? undefined : limitedMessage));
  };

  const checkRateLimit: RateLimitCheckFn = (fieldName, params, options) => {
    const bucket = getBucketKey(fieldName, params.context, params.args, options.identityArgs);
    const previous = pendingBuckets.get(bucket) ?? Promise.resolve(undefined);
    const current = previous
      .catch(() => undefined)
      .then(() => runCheck(fieldName, params, options));
    pendingBuckets.set(bucket, current);
    return current.finally(() => {
      if (pendingBuckets.get(bucket) === current) {
        pendingBuckets.delete(bucket);
      }
    });
  };
  return checkRateLimit;
}

/**
 * Mesh `@rateLimit(window:)` grammar (parse-duration): single units, compounds,
 * clock, and ISO-8601 periods. Whole positive milliseconds only.
 */
function parseWindowMs(window: string | undefined): number {
  if (!window) {
    return 60_000;
  }
  const trimmed = window.trim();
  // parse-duration recommends keeping sensitive inputs short.
  if (!trimmed || trimmed.length > 100) {
    return 60_000;
  }
  const parsed = parseDuration(trimmed);
  if (typeof parsed === 'number' && Number.isFinite(parsed) && parsed > 0) {
    return Math.max(1, Math.round(parsed));
  }
  const asNumber = Number(trimmed);
  if (Number.isFinite(asNumber) && asNumber > 0) {
    return Math.max(1, Math.round(asNumber));
  }
  return 60_000;
}
