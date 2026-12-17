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

  private async getCacheKey(identity: Identity): Promise<string> {
    const hash = await hashSHA256(
      JSON.stringify([identity.contextIdentity, identity.fieldIdentity]),
    );
    return `rate-limit:sha256:${hash}`;
  }

  async getForIdentity(identity: Identity): Promise<number[]> {
    return (await this.cache.get(await this.getCacheKey(identity))) || [];
  }

  async setForIdentity(identity: Identity, timestamps: number[], windowMs: number) {
    await this.cache.set(await this.getCacheKey(identity), timestamps, { ttl: windowMs / 1000 });
  }

  /**
   * Atomic admit when the cache can run Lua (Redis). Falls back is unused: callers check
   * `hasAtomicConsume` before preferring this over get/set.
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
    const key = await this.getCacheKey(identity);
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
    // When Redis evaluate is available, use atomic consume locally until
    // `@envelop/rate-limiter` preferring Store.consume is published and bumped here.
    if (store.hasAtomicConsume() && typeof store.consume === 'function') {
      const identityArgs = options.identityArgs ?? [];
      const fieldIdentity = getFieldIdentity(fieldName, identityArgs, params.args);
      const contextIdentity = String(params.context);
      const windowMs = parseWindowMs(options.window);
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
    return rateLimiterFn(fieldName, params, options);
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

function parseWindowMs(window: string | undefined): number {
  if (!window) {
    return 60_000;
  }
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/i.exec(window.trim());
  if (!match) {
    const asNumber = Number(window);
    return Number.isFinite(asNumber) ? asNumber : 60_000;
  }
  const value = Number(match[1]);
  const unit = (match[2] || 'ms').toLowerCase();
  switch (unit) {
    case 's':
      return value * 1000;
    case 'm':
      return value * 60_000;
    case 'h':
      return value * 3_600_000;
    default:
      return value;
  }
}
