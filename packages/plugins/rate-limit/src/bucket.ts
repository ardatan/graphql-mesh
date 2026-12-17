import parseDuration from 'parse-duration';
import { Store, type Identity } from '@envelop/rate-limiter';
import {
  getFieldIdentity,
  getGraphQLRateLimiter,
} from '@envelop/rate-limiter/get-graphql-rate-limiter';
import { hashSHA256 } from '@graphql-mesh/hash-sha256';
import type { KeyValueCache } from '@graphql-mesh/types';
import { RATE_LIMIT_CONSUME_LUA } from './consume-lua.js';

type CacheWithEvaluate = KeyValueCache & {
  evaluate?: (script: string, keys: string[], args?: Array<string | number>) => Promise<unknown>;
};

class RateLimitMeshStore extends Store {
  constructor(private cache: CacheWithEvaluate) {
    super();
  }

  private async identityHash(identity: Identity): Promise<string> {
    return hashSHA256(JSON.stringify([identity.contextIdentity, identity.fieldIdentity]));
  }

  /** Legacy JSON timestamp-array keys (get/set path). */
  private async getLegacyCacheKey(identity: Identity): Promise<string> {
    return `rate-limit:sha256:${await this.identityHash(identity)}`;
  }

  /**
   * Sorted-set keys for atomic consume. Separate namespace so live JSON buckets from
   * older Mesh versions never WRONGTYPE the Lua path (and vice versa).
   */
  private async getAtomicCacheKey(identity: Identity): Promise<string> {
    return `rate-limit:zset:sha256:${await this.identityHash(identity)}`;
  }

  async getForIdentity(identity: Identity): Promise<number[]> {
    return (await this.cache.get(await this.getLegacyCacheKey(identity))) || [];
  }

  async setForIdentity(identity: Identity, timestamps: number[], windowMs: number) {
    await this.cache.set(await this.getLegacyCacheKey(identity), timestamps, {
      ttl: windowMs / 1000,
    });
  }

  /**
   * Atomic admit when the cache can run Lua (Redis). Callers check `hasAtomicConsume`
   * before preferring this over get/set.
   */
  async consume(
    identity: Identity,
    options: {
      max: number;
      windowMs: number;
      callCount?: number;
      uncountRejected?: boolean;
      readOnly?: boolean;
      timestamp?: number;
    },
  ): Promise<boolean> {
    if (!this.hasAtomicConsume()) {
      throw new Error('RateLimitMeshStore.consume requires a cache with evaluate() (Redis)');
    }
    const timestamp = options.timestamp ?? Date.now();
    const callCount = options.callCount ?? 1;
    const key = await this.getAtomicCacheKey(identity);
    const members = Array.from(
      { length: callCount },
      (_, i) => `${timestamp}:${i}:${Math.random()}`,
    );
    const admitted = await this.cache.evaluate!(
      RATE_LIMIT_CONSUME_LUA,
      [key],
      [
        timestamp,
        options.windowMs,
        options.max,
        callCount,
        options.uncountRejected ? 1 : 0,
        options.readOnly ? 1 : 0,
        ...members,
      ],
    );
    return admitted === 1 || admitted === '1';
  }

  hasAtomicConsume(): boolean {
    return typeof this.cache.evaluate === 'function';
  }
}

export function getBucketKey(
  fieldName: string,
  identifier: string,
  args: Record<string, unknown>,
  identityArgs?: readonly string[] | null,
) {
  return JSON.stringify([identifier, getFieldIdentity(fieldName, identityArgs ?? [], args)]);
}

export function createRateLimiter(cache: KeyValueCache) {
  const store = new RateLimitMeshStore(cache);
  const rateLimiterFn = getGraphQLRateLimiter({
    identifyContext: identity => identity,
    store,
  });
  const pendingBuckets = new Map<string, Promise<string | undefined>>();

  const runCheck: typeof rateLimiterFn = (fieldName, params, options) => {
    // Mesh owns window parsing (parse-duration). Redis uses the ms value directly;
    // the non-Redis envelop path re-parses `window`, so pass a normalized `${ms}ms`.
    const windowMs = parseWindowMs(options.window);
    if (store.hasAtomicConsume() && typeof store.consume === 'function') {
      const identityArgs = options.identityArgs ?? [];
      const fieldIdentity = getFieldIdentity(fieldName, identityArgs, params.args);
      const contextIdentity = String(params.context);
      const maxCalls = Number(options.max) || 5;
      const callCount =
        (options.arrayLengthField &&
          (params.args[options.arrayLengthField] as { length?: number } | undefined)?.length) ||
        1;
      const timestamp = Date.now();
      return store
        .consume(
          { contextIdentity, fieldIdentity },
          {
            max: maxCalls,
            windowMs,
            callCount,
            uncountRejected: options.uncountRejected,
            readOnly: options.readOnly,
            timestamp,
          },
        )
        .then(admitted =>
          admitted
            ? undefined
            : options.message || `You are trying to access '${fieldName}' too often`,
        );
    }
    return rateLimiterFn(fieldName, params, {
      ...options,
      window: `${windowMs}ms`,
    });
  };

  const checkRateLimit: typeof rateLimiterFn = (fieldName, params, options) => {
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
 * clock, and ISO-8601 periods. Rejects non-positive / unparseable input.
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
    return parsed;
  }
  const asNumber = Number(trimmed);
  return Number.isFinite(asNumber) && asNumber > 0 ? asNumber : 60_000;
}
