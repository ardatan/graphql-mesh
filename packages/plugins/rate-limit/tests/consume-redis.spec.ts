/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import RedisCache from '@graphql-mesh/cache-redis';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { evalOnRedisCache, RATE_LIMIT_CONSUME_LUA } from '../src/redis-atomic.js';
import { graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (atomic Redis consume)', () => {
  const envBackup = {
    REDIS_HOST: process.env.REDIS_HOST,
    REDIS_PORT: process.env.REDIS_PORT,
  };

  beforeEach(() => {
    delete process.env.REDIS_HOST;
    delete process.env.REDIS_PORT;
  });

  afterEach(() => {
    if (envBackup.REDIS_HOST === undefined) {
      delete process.env.REDIS_HOST;
    } else {
      process.env.REDIS_HOST = envBackup.REDIS_HOST;
    }
    if (envBackup.REDIS_PORT === undefined) {
      delete process.env.REDIS_PORT;
    } else {
      process.env.REDIS_PORT = envBackup.REDIS_PORT;
    }
  });

  it('does not over-admit concurrent requests across two plugin instances', async () => {
    using cache = new RedisCache({
      log: { debug() {}, error() {}, info() {}, warn() {} } as never,
    });
    const schema = makeExecutableSchema({
      typeDefs: 'type Query { foo: String }',
      resolvers: { Query: { foo: () => 'bar' } },
    });
    const config = [
      {
        type: 'Query',
        field: 'foo',
        max: 50,
        ttl: 60_000,
        identifier: 'shared-client',
      },
    ];
    const getEnvelopedA = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config })],
    });
    const getEnvelopedB = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config })],
    });

    const run = async (getEnveloped: typeof getEnvelopedA) => {
      const { schema: s, execute, contextFactory } = getEnveloped({});
      return execute({
        schema: s,
        document: parse('{ foo }'),
        contextValue: await contextFactory(),
      });
    };

    const results = await Promise.all(
      Array.from({ length: 60 }, (_, i) => run(i % 2 === 0 ? getEnvelopedA : getEnvelopedB)),
    );
    const admitted = results.filter(r => r.data?.foo === 'bar' && !r.errors).length;
    const limited = results.filter(r => r.errors?.length).length;
    expect(admitted).toBe(50);
    expect(limited).toBe(10);
  });

  it('honors unexpired legacy JSON quota when using the zset path', async () => {
    using cache = new RedisCache<number[]>({
      log: { debug() {}, error() {}, info() {}, warn() {} } as never,
    });
    const { createRateLimiter } = await import('../src/bucket.js');
    const { hashSHA256 } = await import('@graphql-mesh/hash-sha256');
    const check = createRateLimiter(cache);
    const fieldIdentity = 'Query.foo';
    const contextIdentity = 'legacy-client';
    const hash = await hashSHA256(JSON.stringify([contextIdentity, fieldIdentity]));
    const legacyKey = `rate-limit:sha256:${hash}`;
    const now = Date.now();
    await cache.set(legacyKey, [now], { ttl: 60 });

    const limited = await check(
      'Query.foo',
      { args: {}, context: contextIdentity },
      { max: 1, window: '1m' },
    );
    expect(limited).toMatch(/too often/i);
  });

  it('removes charged members when PEXPIRE fails and DEL is denied', async () => {
    using cache = new RedisCache({
      log: { debug() {}, error() {}, info() {}, warn() {} } as never,
    });
    const key = 'rate-limit:zset:sha256:pexpire-fail-test';
    const now = Date.now();
    const member = `${now}:0:member`;

    const patched = RATE_LIMIT_CONSUME_LUA.replace(
      /local ok, err = pcall\(redis\.call, 'PEXPIRE', KEYS\[1\], windowMs\)/,
      "local ok, err = false, 'ERR pexpire denied'",
    ).replace(/local delOk = pcall\(redis\.call, 'DEL', KEYS\[1\]\)/, 'local delOk = false');

    await expect(
      evalOnRedisCache(cache, patched, [key], [now, 60_000, 5, 1, 0, 0, member]),
    ).rejects.toThrow(/pexpire denied/i);

    const leftover = await evalOnRedisCache(
      cache,
      `return redis.call('ZSCORE', KEYS[1], ARGV[1])`,
      [key],
      [member],
    );
    expect(leftover == null || leftover === false).toBe(true);
  });

  it('deletes the key when post-write PEXPIRE fails and DEL works', async () => {
    using cache = new RedisCache({
      log: { debug() {}, error() {}, info() {}, warn() {} } as never,
    });
    const key = 'rate-limit:zset:sha256:pexpire-del-test';
    const now = Date.now();
    const member = `${now}:0:member`;

    const patched = RATE_LIMIT_CONSUME_LUA.replace(
      /local ok, err = pcall\(redis\.call, 'PEXPIRE', KEYS\[1\], windowMs\)/,
      "local ok, err = false, 'ERR pexpire denied'",
    );

    await expect(
      evalOnRedisCache(cache, patched, [key], [now, 60_000, 5, 1, 0, 0, member]),
    ).rejects.toThrow(/pexpire denied/i);

    const exists = await evalOnRedisCache(cache, `return redis.call('EXISTS', KEYS[1])`, [key], []);
    expect(exists === 0 || exists === '0').toBe(true);
  });
});
