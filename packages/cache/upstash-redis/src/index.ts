import { process } from '@graphql-mesh/cross-helpers';
import type {
  KeyValueCache,
  KeyValueCacheSetOptions,
  KeyValueCacheSets,
} from '@graphql-mesh/types';
import { Redis, type RedisConfigNodejs } from '@upstash/redis';
import { DisposableSymbols } from '@whatwg-node/disposablestack';

export default class UpstashRedisCache implements KeyValueCache, KeyValueCacheSets {
  private redis: Redis;
  private abortCtrl = new AbortController();
  constructor(config?: Partial<RedisConfigNodejs>) {
    this.redis = new Redis({
      url: process.env.UPSTASH_REDIS_REST_URL,
      token: process.env.UPSTASH_REDIS_REST_TOKEN,
      enableAutoPipelining: true,
      signal: this.abortCtrl.signal,
      latencyLogging: !!process.env.DEBUG,
      ...config,
    });
  }

  get<T>(key: string) {
    return this.redis.get<T>(key);
  }

  set<T>(key: string, value: T, options?: { ttl?: number }) {
    if (options?.ttl) {
      return this.redis.set(key, value, {
        px: options.ttl * 1000,
      });
    } else {
      return this.redis.set(key, value);
    }
  }

  delete(key: string) {
    return this.redis.del(key).then(num => num > 0);
  }

  async getKeysByPrefix(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    let cursor = '0';
    do {
      const result = await this.redis.scan(cursor, {
        match: prefix + '*',
        count: 100,
      });
      cursor = result[0];
      keys.push(...result[1]);
    } while (cursor !== '0');
    return keys;
  }

  async addSetMembers(
    key: string,
    members: Iterable<string>,
    options?: KeyValueCacheSetOptions,
  ): Promise<void> {
    const list = [...members];
    if (list.length === 0) {
      return;
    }
    await this.redis.sadd(key, list[0], ...list.slice(1));
    if (options?.ttl && options.ttl > 0) {
      await this.redis.expire(key, Math.ceil(options.ttl));
    }
  }

  getSetMembers(key: string): Promise<string[]> {
    return this.redis.smembers<string[]>(key);
  }

  async removeSetMembers(key: string, members: Iterable<string>): Promise<void> {
    const list = [...members];
    if (list.length === 0) {
      return;
    }
    await this.redis.srem(key, list[0], ...list.slice(1));
  }

  [DisposableSymbols.dispose]() {
    return this.abortCtrl.abort();
  }
}
