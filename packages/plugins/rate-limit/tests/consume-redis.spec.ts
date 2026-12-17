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

  it('removes charged members when PEXPIRE fails and DEL is denied', async () => {
    using cache = new RedisCache({
      log: { debug() {}, error() {}, info() {}, warn() {} } as never,
    });
    const key = 'rate-limit:sha256:pexpire-fail-test';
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

  it('keeps the same admit decision when EVAL is replayed with the same members', async () => {
    using cache = new RedisCache({
      log: { debug() {}, error() {}, info() {}, warn() {} } as never,
    });
    const key = 'rate-limit:sha256:eval-replay-test';
    const now = Date.now();
    // Fill to max-1, then admit one at the boundary; replay must still admit.
    for (let i = 0; i < 4; i++) {
      const fill = `${now}:fill:${i}`;
      const admitted = await evalOnRedisCache(
        cache,
        RATE_LIMIT_CONSUME_LUA,
        [key],
        [now, 60_000, 5, 1, 0, 0, fill],
      );
      expect(admitted === 1 || admitted === '1').toBe(true);
    }
    const member = `${now}:0:replay-member`;
    const args = [now, 60_000, 5, 1, 0, 0, member];
    const first = await evalOnRedisCache(cache, RATE_LIMIT_CONSUME_LUA, [key], args);
    const replay = await evalOnRedisCache(cache, RATE_LIMIT_CONSUME_LUA, [key], args);
    expect(first === 1 || first === '1').toBe(true);
    expect(replay === 1 || replay === '1').toBe(true);

    // Rejected-and-counted replay must stay rejected (uncountRejected=0).
    const rejectMember = `${now}:0:reject-replay`;
    const rejectArgs = [now, 60_000, 5, 1, 0, 0, rejectMember];
    const rejected = await evalOnRedisCache(cache, RATE_LIMIT_CONSUME_LUA, [key], rejectArgs);
    const rejectedReplay = await evalOnRedisCache(cache, RATE_LIMIT_CONSUME_LUA, [key], rejectArgs);
    expect(rejected === 0 || rejected === '0').toBe(true);
    expect(rejectedReplay === 0 || rejectedReplay === '0').toBe(true);
  });

  it('deletes the key when post-write PEXPIRE fails and DEL works', async () => {
    using cache = new RedisCache({
      log: { debug() {}, error() {}, info() {}, warn() {} } as never,
    });
    const key = 'rate-limit:sha256:pexpire-del-test';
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
