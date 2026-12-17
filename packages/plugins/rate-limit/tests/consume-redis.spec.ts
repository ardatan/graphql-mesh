/* eslint-disable import/no-extraneous-dependencies */
import { setTimeout } from 'timers/promises';
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import RedisCache from '@graphql-mesh/cache-redis';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import {
  evalOnRedisCache,
  idempotencyKeyFor,
  RATE_LIMIT_CONSUME_LUA,
} from '../src/redis-atomic.js';
import { createQuery, graphQLEnginePlugin } from './helpers.js';

function consumeArgs(now: number, max: number, member: string, uncountRejected = 0) {
  return [now, 60_000, max, 1, uncountRejected, 0, member];
}

function consumeKeys(bucket: string, requestId: string) {
  return [bucket, idempotencyKeyFor(bucket, requestId)];
}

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

  // Ported from graphql-hive/gateway e2e/federation-rate-limiting (calmdown), Redis path.
  it('should rate limit with calmdown on RedisCache', async () => {
    const rateLimitTtl = 200;
    using cache = new RedisCache({
      log: { debug() {}, error() {}, info() {}, warn() {} } as never,
    });
    const execute = createQuery({
      cache,
      mode: 'config',
      field: 'foo',
      max: 5,
      ttl: rateLimitTtl,
      identifier: 'anonymous',
      message: 'Rate limit of "Query.foo" exceeded for "anonymous"',
    });
    const query = '{ foo }';

    for (let i = 0; i < 5; i++) {
      for (let j = 0; j < 5; j++) {
        await expect(execute({}, {}, query)).resolves.toEqual({
          data: { foo: 'bar' },
        });
      }
      await expect(execute({}, {}, query)).resolves.toEqual({
        errors: expect.arrayContaining([
          expect.objectContaining({
            message: 'Rate limit of "Query.foo" exceeded for "anonymous"',
          }),
        ]),
      });
      await setTimeout(rateLimitTtl);
    }
  });

  // Ported from graphql-hive/gateway e2e/federation-rate-limiting (pressure), Redis path.
  it('should rate limit under pressure on RedisCache', async () => {
    const rateLimitTtl = 200;
    using cache = new RedisCache({
      log: { debug() {}, error() {}, info() {}, warn() {} } as never,
    });
    const execute = createQuery({
      cache,
      mode: 'config',
      field: 'foo',
      max: 5,
      ttl: rateLimitTtl,
      identifier: 'anonymous',
      message: 'Rate limit of "Query.foo" exceeded for "anonymous"',
    });
    const query = '{ foo }';

    for (let i = 0; i < 5; i++) {
      if (i > 0) {
        await expect(execute({}, {}, query)).resolves.toEqual({
          errors: expect.arrayContaining([
            expect.objectContaining({
              message: 'Rate limit of "Query.foo" exceeded for "anonymous"',
            }),
          ]),
        });
        await setTimeout(rateLimitTtl);
      }

      for (let j = 0; j < 5; j++) {
        await expect(execute({}, {}, query)).resolves.toEqual({
          data: { foo: 'bar' },
        });
      }

      await expect(execute({}, {}, query)).resolves.toEqual({
        errors: expect.arrayContaining([
          expect.objectContaining({
            message: 'Rate limit of "Query.foo" exceeded for "anonymous"',
          }),
        ]),
      });

      const ttl = AbortSignal.timeout(rateLimitTtl);
      while (!ttl.aborted) {
        await execute({}, {}, query);
      }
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

  it('preserves the original admit decision when EVAL is replayed after another charge', async () => {
    using cache = new RedisCache({
      log: { debug() {}, error() {}, info() {}, warn() {} } as never,
    });
    const key = 'rate-limit:sha256:{eval-replay-test}';
    const now = Date.now();
    const requestA = `${now}:a`;
    const memberA = `${requestA}:0`;
    const keysA = consumeKeys(key, requestA);
    const argsA = consumeArgs(now, 1, memberA);

    const firstA = await evalOnRedisCache(cache, RATE_LIMIT_CONSUME_LUA, keysA, argsA);
    expect(firstA === 1 || firstA === '1').toBe(true);

    // Intervening reject-and-count (uncountRejected=0) before A's lost-reply resend.
    const requestB = `${now}:b`;
    const rejectedB = await evalOnRedisCache(
      cache,
      RATE_LIMIT_CONSUME_LUA,
      consumeKeys(key, requestB),
      consumeArgs(now, 1, `${requestB}:0`, 0),
    );
    expect(rejectedB === 0 || rejectedB === '0').toBe(true);

    const replayA = await evalOnRedisCache(cache, RATE_LIMIT_CONSUME_LUA, keysA, argsA);
    expect(replayA === 1 || replayA === '1').toBe(true);
  });

  it('removes charged members when PEXPIRE fails and DEL is denied', async () => {
    using cache = new RedisCache({
      log: { debug() {}, error() {}, info() {}, warn() {} } as never,
    });
    const key = 'rate-limit:sha256:{pexpire-fail-test}';
    const now = Date.now();
    const requestId = `${now}:pexpire-fail`;
    const member = `${requestId}:0`;

    const patched = RATE_LIMIT_CONSUME_LUA.replace(
      /local ok, err = pcall\(redis\.call, 'PEXPIRE', KEYS\[1\], windowMs\)/,
      "local ok, err = false, 'ERR pexpire denied'",
    ).replace(/local delOk = pcall\(redis\.call, 'DEL', KEYS\[1\]\)/, 'local delOk = false');

    await expect(
      evalOnRedisCache(cache, patched, consumeKeys(key, requestId), consumeArgs(now, 5, member)),
    ).rejects.toThrow(/pexpire denied/i);

    const leftover = await evalOnRedisCache(
      cache,
      `return redis.call('ZSCORE', KEYS[1], ARGV[1])`,
      [key],
      [member],
    );
    expect(leftover == null || leftover === false).toBe(true);

    const idemp = await evalOnRedisCache(
      cache,
      `return redis.call('GET', KEYS[1])`,
      [idempotencyKeyFor(key, requestId)],
      [],
    );
    expect(idemp == null || idemp === false).toBe(true);
  });

  it('deletes the key when post-write PEXPIRE fails and DEL works', async () => {
    using cache = new RedisCache({
      log: { debug() {}, error() {}, info() {}, warn() {} } as never,
    });
    const key = 'rate-limit:sha256:{pexpire-del-test}';
    const now = Date.now();
    const requestId = `${now}:pexpire-del`;
    const member = `${requestId}:0`;

    const patched = RATE_LIMIT_CONSUME_LUA.replace(
      /local ok, err = pcall\(redis\.call, 'PEXPIRE', KEYS\[1\], windowMs\)/,
      "local ok, err = false, 'ERR pexpire denied'",
    );

    await expect(
      evalOnRedisCache(cache, patched, consumeKeys(key, requestId), consumeArgs(now, 5, member)),
    ).rejects.toThrow(/pexpire denied/i);

    const exists = await evalOnRedisCache(cache, `return redis.call('EXISTS', KEYS[1])`, [key], []);
    expect(exists === 0 || exists === '0').toBe(true);
  });
});
