import type { KeyValueCache } from '@graphql-mesh/types';
import { idempotencyTtlMs, RATE_LIMIT_CONSUME_LUA } from './redis-consume-lua.js';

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

/** True when `cache` is a RedisCache with `client.eval` (Lua path). */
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

/** Idempotency key sharing the bucket's `{hash}` tag (Redis Cluster). */
export function idempotencyKeyFor(bucketKey: string, requestId: string): string {
  return `${bucketKey}:idemp:${requestId}`;
}

export type AtomicConsumeResult = {
  admitted: boolean;
  members: string[];
  idempotencyKey: string;
};

/** Atomic sliding-window admit. Caller must pass a RedisCache. */
export function atomicConsume(
  cache: KeyValueCache,
  options: AtomicConsumeOptions,
): Promise<boolean> {
  return atomicConsumeDetailed(cache, options).then(result => result.admitted);
}

/** Same admit path, plus the members written so a later ceiling failure can undo them. */
export function atomicConsumeDetailed(
  cache: KeyValueCache,
  options: AtomicConsumeOptions,
): Promise<AtomicConsumeResult> {
  const timestamp = options.timestamp ?? Date.now();
  const cost = options.cost ?? 1;
  const requestId = `${timestamp}:${Math.random()}`;
  const members = Array.from({ length: cost }, (_, i) => `${requestId}:${i}`);
  const idempotencyKey = idempotencyKeyFor(options.key, requestId);
  return evalOnRedisCache(
    cache,
    RATE_LIMIT_CONSUME_LUA,
    [options.key, idempotencyKey],
    [
      timestamp,
      options.windowMs,
      options.max,
      cost,
      options.uncountRejected ? 1 : 0,
      options.readOnly ? 1 : 0,
      idempotencyTtlMs(options.windowMs),
      ...members,
    ],
  ).then(admitted => ({
    admitted: admitted === 1 || admitted === '1',
    members: options.readOnly ? [] : members,
    idempotencyKey,
  }));
}

export async function refundRedisCharge(
  cache: KeyValueCache,
  key: string,
  members: readonly string[],
  idempotencyKey: string,
): Promise<void> {
  if (members.length === 0) {
    return;
  }
  await evalOnRedisCache(
    cache,
    `
for i = 1, #ARGV do
  redis.call('ZREM', KEYS[1], ARGV[i])
end
redis.call('DEL', KEYS[2])
return 1
`.trim(),
    [key, idempotencyKey],
    [...members],
  );
}

export {
  RATE_LIMIT_CONSUME_LUA,
  IDEMPOTENCY_TTL_FLOOR_MS,
  idempotencyTtlMs,
} from './redis-consume-lua.js';
