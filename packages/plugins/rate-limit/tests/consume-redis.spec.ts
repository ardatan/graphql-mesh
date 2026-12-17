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
  idempotencyTtlMs,
  RATE_LIMIT_CONSUME_LUA,
} from '../src/redis-atomic.js';
import { createQuery, graphQLEnginePlugin } from './helpers.js';

function consumeArgs(
  now: number,
  max: number,
  member: string,
  uncountRejected = 0,
  windowMs = 60_000,
) {
  return [now, windowMs, max, 1, uncountRejected, 0, idempotencyTtlMs(windowMs), member];
}

function consumeKeys(bucket: string, requestId: string) {
  return [bucket, idempotencyKeyFor(bucket, requestId)];
}

/** Pin `redis.call('TIME')` inside a consume script for deterministic skew tests. */
function withFixedRedisTime(script: string, seconds: number, microseconds: number): string {
  return script.replace(
    "local time = redis.call('TIME')",
    `local time = {'${seconds}', '${microseconds}'}`,
  );
}
describe('Rate Limit Plugin (atomic Redis consume)', () => {
  const envBackup = {
    REDIS_HOST: process.env.REDIS_HOST,
    REDIS_PORT: process.env.REDIS_PORT,
  };

  beforeEach(async () => {
    delete process.env.REDIS_HOST;
    delete process.env.REDIS_PORT;
    // ioredis-mock shares one in-memory store across RedisCache instances; clear it
    // so long-lived `:idemp:` keys from prior cases cannot affect later windows.
    using cache = new RedisCache({
      log: { debug() {}, error() {}, info() {}, warn() {} } as never,
    });
    await evalOnRedisCache(cache, `return redis.call('FLUSHDB')`, [], []);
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

  // Ported from graphql-hive/gateway e2e/federation-rate-limiting (calmdown + pressure).
  // Full Mesh compose+serve coverage: e2e/federation-rate-limiting (config + @rateLimit).
  describe.each(['config', 'directive'] as const)('%s Gateway e2e ports on RedisCache', mode => {
    it('should rate limit with calmdown on RedisCache', async () => {
      const rateLimitTtl = 200;
      const identity = `calmdown-anonymous-${mode}`;
      const limitedMessage = `Rate limit of "Query.foo" exceeded for "${identity}"`;
      using cache = new RedisCache({
        log: { debug() {}, error() {}, info() {}, warn() {} } as never,
      });
      const execute = createQuery({
        cache,
        mode,
        field: 'foo',
        max: 5,
        ttl: rateLimitTtl,
        identifier: identity,
        message: limitedMessage,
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
              message: limitedMessage,
            }),
          ]),
        });
        await setTimeout(rateLimitTtl + 50);
      }
    });

    it('should rate limit under pressure on RedisCache', async () => {
      const rateLimitTtl = 200;
      const identity = `pressure-anonymous-${mode}`;
      const limitedMessage = `Rate limit of "Query.foo" exceeded for "${identity}"`;
      using cache = new RedisCache({
        log: { debug() {}, error() {}, info() {}, warn() {} } as never,
      });
      const execute = createQuery({
        cache,
        mode,
        field: 'foo',
        max: 5,
        ttl: rateLimitTtl,
        identifier: identity,
        message: limitedMessage,
      });
      const query = '{ foo }';

      for (let i = 0; i < 3; i++) {
        if (i > 0) {
          await expect(execute({}, {}, query)).resolves.toEqual({
            errors: expect.arrayContaining([
              expect.objectContaining({
                message: limitedMessage,
              }),
            ]),
          });
          await setTimeout(rateLimitTtl + 50);
        }

        for (let j = 0; j < 5; j++) {
          await expect(execute({}, {}, query)).resolves.toEqual({
            data: { foo: 'bar' },
          });
        }

        await expect(execute({}, {}, query)).resolves.toEqual({
          errors: expect.arrayContaining([
            expect.objectContaining({
              message: limitedMessage,
            }),
          ]),
        });

        // Short burst only: a full-window hammer creates one `:idemp:` key per attempt
        // (10s floor) and slows ioredis-mock enough for the 200ms zset TTL to expire mid-burst.
        const ttl = AbortSignal.timeout(40);
        while (!ttl.aborted) {
          await execute({}, {}, query);
        }
      }
    });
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

  it('keeps admit on replay after the quota window expires but before idemp TTL', async () => {
    using cache = new RedisCache({
      log: { debug() {}, error() {}, info() {}, warn() {} } as never,
    });
    const key = 'rate-limit:sha256:{idemp-ttl-floor-test}';
    const windowMs = 200;
    const now = Date.now();
    const requestA = `${now}:a`;
    const keysA = consumeKeys(key, requestA);
    const argsA = consumeArgs(now, 1, `${requestA}:0`, 0, windowMs);

    const firstA = await evalOnRedisCache(cache, RATE_LIMIT_CONSUME_LUA, keysA, argsA);
    expect(firstA === 1 || firstA === '1').toBe(true);
    expect(idempotencyTtlMs(windowMs)).toBeGreaterThan(windowMs);

    await setTimeout(windowMs + 50);

    const requestB = `${Date.now()}:b`;
    const admittedB = await evalOnRedisCache(
      cache,
      RATE_LIMIT_CONSUME_LUA,
      consumeKeys(key, requestB),
      consumeArgs(Date.now(), 1, `${requestB}:0`, 0, windowMs),
    );
    expect(admittedB === 1 || admittedB === '1').toBe(true);

    const replayA = await evalOnRedisCache(cache, RATE_LIMIT_CONSUME_LUA, keysA, argsA);
    expect(replayA === 1 || replayA === '1').toBe(true);
  });

  it('scores charges at Redis TIME so a lagging client cannot expire early', async () => {
    using cache = new RedisCache({
      log: { debug() {}, error() {}, info() {}, warn() {} } as never,
    });
    const key = 'rate-limit:sha256:{lagging-clock-score-test}';
    const windowMs = 200;
    // CR: Mesh clock 150ms behind Redis — score must be serverNow, not argvNow.
    const serverSec = 20;
    const serverUsec = 950_000;
    const serverNow = 20_950;
    const laggingNow = serverNow - 150;
    const lua = withFixedRedisTime(RATE_LIMIT_CONSUME_LUA, serverSec, serverUsec);
    const requestA = `${laggingNow}:a`;
    const first = await evalOnRedisCache(
      cache,
      lua,
      consumeKeys(key, requestA),
      consumeArgs(laggingNow, 1, `${requestA}:0`, 0, windowMs),
    );
    expect(first === 1 || first === '1').toBe(true);

    const score = await evalOnRedisCache(
      cache,
      `return redis.call('ZSCORE', KEYS[1], ARGV[1])`,
      [key],
      [`${requestA}:0`],
    );
    expect(Number(score)).toBe(serverNow);

    // 51ms later on Redis: still inside the 200ms window.
    const luaLater = withFixedRedisTime(RATE_LIMIT_CONSUME_LUA, 21, 1_000);
    const requestB = `${serverNow + 51}:b`;
    const denied = await evalOnRedisCache(
      cache,
      luaLater,
      consumeKeys(key, requestB),
      consumeArgs(serverNow + 51, 1, `${requestB}:0`, 1, windowMs),
    );
    expect(denied === 0 || denied === '0').toBe(true);
  });

  it('bumps a stale ARGV clock so a short-window charge survives a fresh follow-up check', async () => {
    using cache = new RedisCache({
      log: { debug() {}, error() {}, info() {}, warn() {} } as never,
    });
    const key = 'rate-limit:sha256:{short-window-stale-charge-test}';
    const windowMs = 200;
    // Outside the live window vs Redis second, but within idemp retention.
    const staleNow = Date.now() - 5_000;
    const requestId = `${staleNow}:late`;
    const member = `${requestId}:0`;

    const admitted = await evalOnRedisCache(
      cache,
      RATE_LIMIT_CONSUME_LUA,
      consumeKeys(key, requestId),
      consumeArgs(staleNow, 1, member, 0, windowMs),
    );
    expect(admitted === 1 || admitted === '1').toBe(true);

    const score = await evalOnRedisCache(
      cache,
      `return redis.call('ZSCORE', KEYS[1], ARGV[1])`,
      [key],
      [member],
    );
    expect(score == null || score === false).toBe(false);
    expect(Number(score)).toBeGreaterThan(staleNow + windowMs);

    const followUpId = `${Date.now()}:fresh`;
    const followUp = await evalOnRedisCache(
      cache,
      RATE_LIMIT_CONSUME_LUA,
      consumeKeys(key, followUpId),
      consumeArgs(Date.now(), 1, `${followUpId}:0`, 0, windowMs),
    );
    expect(followUp === 0 || followUp === '0').toBe(true);
  });

  it('does not let a stale-clock request prune a live peer charge', async () => {
    using cache = new RedisCache({
      log: { debug() {}, error() {}, info() {}, warn() {} } as never,
    });
    const key = 'rate-limit:sha256:{stale-clock-prune-test}';
    const windowMs = 200;
    const peerMember = 'peer:near-cutoff';
    // Controlled Redis TIME: peer scored 50ms before serverNow stays inside a 200ms window.
    // Peer score in (serverNow - window, serverFloor + 999 - window] so the correct
    // serverNow cutoff keeps it while the old serverFloor+999 cutoff would prune it.
    const serverSec = 20;
    const serverUsec = 950_000;
    const serverFloor = serverSec * 1000;
    const serverNow = serverFloor + Math.floor(serverUsec / 1000); // 20_950
    const peerScore = serverFloor + 780; // 20_780: kept by serverNow, pruned by floor+999
    const lua = withFixedRedisTime(RATE_LIMIT_CONSUME_LUA, serverSec, serverUsec);

    await evalOnRedisCache(
      cache,
      `
redis.call('ZADD', KEYS[1], tonumber(ARGV[1]), ARGV[2])
redis.call('PEXPIRE', KEYS[1], 60000)
return 1
`.trim(),
      [key],
      [peerScore, peerMember],
    );

    const staleNow = serverNow - 5_000;
    const staleId = `${staleNow}:stale`;
    const staleArgs = consumeArgs(staleNow, 1, `${staleId}:0`, 0, windowMs);
    const readOnlyArgs = [...staleArgs.slice(0, 5), 1, ...staleArgs.slice(6)];

    // Read-only first so denial cannot depend on a rejected mutating charge.
    const staleReadOnly = await evalOnRedisCache(
      cache,
      lua,
      consumeKeys(key, `${staleId}:ro`),
      readOnlyArgs,
    );
    expect(staleReadOnly === 0 || staleReadOnly === '0').toBe(true);

    const staleMutating = await evalOnRedisCache(
      cache,
      lua,
      consumeKeys(key, staleId),
      // uncountRejected so a wrong admit is the only way to add a second charge.
      consumeArgs(staleNow, 1, `${staleId}:0`, 1, windowMs),
    );
    expect(staleMutating === 0 || staleMutating === '0').toBe(true);

    const kept = await evalOnRedisCache(
      cache,
      `return redis.call('ZSCORE', KEYS[1], ARGV[1])`,
      [key],
      [peerMember],
    );
    expect(kept == null || kept === false).toBe(false);
    expect(Number(kept)).toBe(peerScore);

    // Restoring the old future-leaning cutoff (serverFloor + 999) would prune the peer.
    const buggyCutoff = withFixedRedisTime(
      RATE_LIMIT_CONSUME_LUA.replace(
        'local cutoffNow = serverNow',
        "local cutoffNow = tonumber(time[1] .. '000') + 999",
      ),
      serverSec,
      serverUsec,
    );
    await evalOnRedisCache(
      cache,
      `
redis.call('DEL', KEYS[1])
redis.call('ZADD', KEYS[1], tonumber(ARGV[1]), ARGV[2])
redis.call('PEXPIRE', KEYS[1], 60000)
return 1
`.trim(),
      [key],
      [peerScore, peerMember],
    );
    const buggyReadOnly = await evalOnRedisCache(
      cache,
      buggyCutoff,
      consumeKeys(key, `${staleId}:buggy-ro`),
      readOnlyArgs,
    );
    expect(buggyReadOnly === 1 || buggyReadOnly === '1').toBe(true);
  });

  it('does not let an ahead-clock peer prune a live charge (skew-safe cutoff)', async () => {
    using cache = new RedisCache({
      log: { debug() {}, error() {}, info() {}, warn() {} } as never,
    });
    const key = 'rate-limit:sha256:{ahead-clock-prune-test}';
    const windowMs = 200;
    // CR: A charges at Redis 20_950; B at Redis 20_951 with argv 21_151 (200ms ahead)
    // must not prune A when max=1.
    const serverSecA = 20;
    const serverUsecA = 950_000;
    const serverNowA = 20_950;
    const luaA = withFixedRedisTime(RATE_LIMIT_CONSUME_LUA, serverSecA, serverUsecA);
    const requestA = `${serverNowA}:a`;
    const firstA = await evalOnRedisCache(
      cache,
      luaA,
      consumeKeys(key, requestA),
      consumeArgs(serverNowA, 1, `${requestA}:0`, 0, windowMs),
    );
    expect(firstA === 1 || firstA === '1').toBe(true);

    const luaB = withFixedRedisTime(RATE_LIMIT_CONSUME_LUA, 20, 951_000);
    const aheadNowB = 21_151;
    const requestB = `${aheadNowB}:b`;
    const deniedB = await evalOnRedisCache(
      cache,
      luaB,
      consumeKeys(key, requestB),
      consumeArgs(aheadNowB, 1, `${requestB}:0`, 1, windowMs),
    );
    expect(deniedB === 0 || deniedB === '0').toBe(true);

    // Old cutoff used argvNow → B would prune A and admit.
    const buggyB = withFixedRedisTime(
      RATE_LIMIT_CONSUME_LUA.replace('local cutoffNow = serverNow', 'local cutoffNow = argvNow'),
      20,
      951_000,
    );
    await evalOnRedisCache(
      cache,
      `
redis.call('DEL', KEYS[1])
redis.call('ZADD', KEYS[1], tonumber(ARGV[1]), ARGV[2])
redis.call('PEXPIRE', KEYS[1], 60000)
return 1
`.trim(),
      [key],
      [serverNowA, `${requestA}:0`],
    );
    const buggyAdmit = await evalOnRedisCache(
      cache,
      buggyB,
      consumeKeys(key, `${requestB}:buggy`),
      consumeArgs(aheadNowB, 1, `${requestB}:buggy:0`, 1, windowMs),
    );
    expect(buggyAdmit === 1 || buggyAdmit === '1').toBe(true);
  });

  it('denies a late replay when the client clock was ahead of Redis at write time', async () => {
    using cache = new RedisCache({
      log: { debug() {}, error() {}, info() {}, warn() {} } as never,
    });
    const key = 'rate-limit:sha256:{ahead-clock-horizon-test}';
    const windowMs = 200;
    const idempTtl = 1_000;
    // Controlled clocks: client 1.5s ahead at write; after idemp expiry Redis is past ARGV.
    const writeSec = 100;
    const writeUsec = 0;
    const serverNowWrite = writeSec * 1000;
    const aheadNow = serverNowWrite + 1_500;
    const requestId = `${aheadNow}:ahead`;
    const member = `${requestId}:0`;
    const keys = consumeKeys(key, requestId);
    const args = [aheadNow, windowMs, 1, 1, 0, 0, idempTtl, member];

    const first = await evalOnRedisCache(
      cache,
      withFixedRedisTime(RATE_LIMIT_CONSUME_LUA, writeSec, writeUsec),
      keys,
      args,
    );
    expect(first === 0 || first === '0' || first === 1 || first === '1').toBe(true);

    // Simulate idemp PX expiry (fixed TIME does not advance key TTLs).
    await evalOnRedisCache(cache, `return redis.call('DEL', KEYS[1])`, [keys[1]], []);

    // Replay after idemp expiry: Redis now well past aheadNow (horizonAge > TTL).
    const replaySec = writeSec + 4;
    const replay = await evalOnRedisCache(
      cache,
      withFixedRedisTime(RATE_LIMIT_CONSUME_LUA, replaySec, writeUsec),
      keys,
      args,
    );
    expect(replay === 0 || replay === '0').toBe(true);
  });
  it('denies without recalculating when ARGV is past the idemp retention horizon', async () => {
    using cache = new RedisCache({
      log: { debug() {}, error() {}, info() {}, warn() {} } as never,
    });
    const key = 'rate-limit:sha256:{past-idemp-horizon-test}';
    const windowMs = 200;
    const idempTtl = idempotencyTtlMs(windowMs);
    const staleNow = Date.now() - idempTtl - 2_000;
    const requestId = `${staleNow}:too-late`;
    const member = `${requestId}:0`;

    const result = await evalOnRedisCache(
      cache,
      RATE_LIMIT_CONSUME_LUA,
      consumeKeys(key, requestId),
      consumeArgs(staleNow, 5, member, 0, windowMs),
    );
    expect(result === 0 || result === '0').toBe(true);

    const score = await evalOnRedisCache(
      cache,
      `return redis.call('ZSCORE', KEYS[1], ARGV[1])`,
      [key],
      [member],
    );
    expect(score == null || score === false).toBe(true);

    const idemp = await evalOnRedisCache(
      cache,
      `return redis.call('GET', KEYS[1])`,
      [idempotencyKeyFor(key, requestId)],
      [],
    );
    expect(idemp == null || idemp === false).toBe(true);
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

  it('removes charged members when the idemp SET fails after ZADD', async () => {
    using cache = new RedisCache({
      log: { debug() {}, error() {}, info() {}, warn() {} } as never,
    });
    const key = 'rate-limit:sha256:{idemp-set-fail-test}';
    const now = Date.now();
    const requestId = `${now}:idemp-set-fail`;
    const member = `${requestId}:0`;

    const patched = RATE_LIMIT_CONSUME_LUA.replace(
      /local setOk, setErr = pcall\(redis\.call, 'SET', KEYS\[2\], admit, 'PX', idempTtlMs\)/,
      "local setOk, setErr = false, 'ERR set denied'",
    );

    await expect(
      evalOnRedisCache(cache, patched, consumeKeys(key, requestId), consumeArgs(now, 5, member)),
    ).rejects.toThrow(/set denied/i);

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
