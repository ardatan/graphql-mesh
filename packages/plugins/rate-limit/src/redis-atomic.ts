import type { KeyValueCache } from '@graphql-mesh/types';
import { RATE_LIMIT_CONSUME_LUA } from './redis-consume-lua.js';

/**
 * Duck-type the ioredis client held by `@graphql-mesh/cache-redis` RedisCache.
 * Not part of KeyValueCache — Redis atomicity stays in this plugin adapter.
 */
type RedisCacheInternals = {
  client?: {
    eval: (
      script: string,
      numKeys: number,
      ...keysAndArgs: Array<string | number>
    ) => Promise<unknown>;
  };
  iamInitPromise?: Promise<void>;
};

export function isRedisCacheBackend(cache: KeyValueCache): boolean {
  const internals = cache as RedisCacheInternals;
  return typeof internals.client?.eval === 'function';
}

/** Run EVAL on a RedisCache instance. For adapter + tests only. */
export async function evalOnRedisCache(
  cache: KeyValueCache,
  script: string,
  keys: string[],
  args: Array<string | number> = [],
): Promise<unknown> {
  const internals = cache as RedisCacheInternals;
  if (typeof internals.client?.eval !== 'function') {
    throw new Error('evalOnRedisCache requires a RedisCache backend');
  }
  if (internals.iamInitPromise) {
    await internals.iamInitPromise;
  }
  return internals.client.eval(script, keys.length, ...keys, ...args.map(arg => String(arg)));
}

export type AtomicConsumeOptions = {
  key: string;
  windowMs: number;
  max: number;
  cost?: number;
  readOnly?: boolean;
  uncountRejected?: boolean;
  timestamp?: number;
};

/**
 * Atomic sliding-window admit when `cache` is RedisCache.
 * Returns `undefined` when the cache is not Redis (caller uses get/set).
 */
export function tryAtomicConsume(
  cache: KeyValueCache,
  options: AtomicConsumeOptions,
): Promise<boolean> | undefined {
  if (!isRedisCacheBackend(cache)) {
    return undefined;
  }
  const timestamp = options.timestamp ?? Date.now();
  const cost = options.cost ?? 1;
  const members = Array.from({ length: cost }, (_, i) => `${timestamp}:${i}:${Math.random()}`);
  return evalOnRedisCache(
    cache,
    RATE_LIMIT_CONSUME_LUA,
    [options.key],
    [
      timestamp,
      options.windowMs,
      options.max,
      cost,
      options.uncountRejected ? 1 : 0,
      options.readOnly ? 1 : 0,
      ...members,
    ],
  ).then(admitted => admitted === 1 || admitted === '1');
}

export { RATE_LIMIT_CONSUME_LUA };
