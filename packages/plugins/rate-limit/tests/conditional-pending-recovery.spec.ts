/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { effectiveBucket, rateLimitCacheKey } from './conditional-helpers.js';
import { graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (pending recovery)', () => {
  it('refunds an abandoned debit after its recovery lease expires', async () => {
    using cache = new InMemoryLRUCache();
    const nodeKey = await rateLimitCacheKey('recover-node', 'Query.foo');
    const stamp = Date.now();
    await cache.set(nodeKey, [stamp], { ttl: 60 });
    await cache.set(
      `${nodeKey}:pending:abandoned`,
      {
        receipt: {
          cacheKey: nodeKey,
          bucket: 'recover',
          windowMs: 60_000,
          timestamp: stamp,
          cost: 1,
          pendingId: 'abandoned',
        },
        expiresAt: Date.now() - 1,
      },
      { ttl: 60 },
    );
    await cache.set(`${nodeKey}:pending-index`, ['abandoned'], { ttl: 60 });
    const schema = makeExecutableSchema({
      typeDefs: 'type Query { foo: String }',
      resolvers: { Query: { foo: () => 'bar' } },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          cache,
          config: [
            {
              type: 'Query',
              field: 'foo',
              max: 1,
              ttl: 60_000,
              identifier: 'recover-node',
              message: 'foo denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse('{ foo }'),
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({ data: { foo: 'bar' } });
    expect(await effectiveBucket(cache, nodeKey)).toHaveLength(1);
    expect(await cache.get(`${nodeKey}:pending:abandoned`)).toBeUndefined();
  });

  it('keeps pending index entries from concurrent limiter instances', async () => {
    using cache = new InMemoryLRUCache();
    const nodeKey = await rateLimitCacheKey('shared-index', 'Query.foo', 120_000);
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    let entered = 0;
    let bothEntered!: () => void;
    const enteredGate = new Promise<void>(resolve => {
      bothEntered = resolve;
    });
    const schema = makeExecutableSchema({
      typeDefs: 'type Query { foo: String }',
      resolvers: {
        Query: {
          foo: async () => {
            entered += 1;
            if (entered === 2) {
              bothEntered();
            }
            await held;
            return 'bar';
          },
        },
      },
    });
    const run = async () => {
      const getEnveloped = envelop({
        plugins: [
          graphQLEnginePlugin,
          useSchema(schema),
          useMeshRateLimit({
            cache,
            config: [
              {
                type: 'Query',
                field: 'foo',
                max: 5,
                ttl: 120_000,
                identifier: 'shared-index',
              },
            ],
          }),
        ],
      });
      const { schema: s, execute, contextFactory } = getEnveloped({});
      return execute({
        schema: s,
        document: parse('{ foo }'),
        contextValue: await contextFactory(),
      });
    };
    const first = run();
    const second = run();
    await enteredGate;
    expect(await cache.getKeysByPrefix(`${nodeKey}:pending-index:`)).toHaveLength(2);
    release();
    expect(await first).toEqual({ data: { foo: 'bar' } });
    expect(await second).toEqual({ data: { foo: 'bar' } });
    expect(await cache.getKeysByPrefix(`${nodeKey}:pending-index:`)).toHaveLength(0);
  });

  it('keeps the remaining pending index entry for the quota window', async () => {
    using cache = new InMemoryLRUCache();
    const nodeKey = await rateLimitCacheKey('index-ttl', 'Query.foo', 120_000);
    const writes: Array<{ key: string; ttl?: number }> = [];
    const wrapped = {
      get: cache.get.bind(cache),
      set: async (key: string, value: unknown, options?: { ttl?: number }) => {
        writes.push({ key, ttl: options?.ttl });
        await cache.set(key, value, options);
      },
      delete: cache.delete.bind(cache),
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
    };
    const holds = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let started = 0;
    let bothStarted!: () => void;
    const startedGate = new Promise<void>(resolve => {
      bothStarted = resolve;
    });
    const schema = makeExecutableSchema({
      typeDefs: 'type Query { foo: String }',
      resolvers: {
        Query: {
          foo: async () => {
            const hold = holds[started]!;
            started += 1;
            if (started === 2) {
              bothStarted();
            }
            await hold.promise;
            return 'bar';
          },
        },
      },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          cache: wrapped as unknown as InMemoryLRUCache,
          config: [
            {
              type: 'Query',
              field: 'foo',
              max: 5,
              ttl: 120_000,
              identifier: 'index-ttl',
            },
          ],
        }),
      ],
    });
    const run = async () => {
      const { schema: s, execute, contextFactory } = getEnveloped({});
      return execute({
        schema: s,
        document: parse('{ foo }'),
        contextValue: await contextFactory(),
      });
    };
    const first = run();
    const second = run();
    await startedGate;
    const markers = await cache.getKeysByPrefix(`${nodeKey}:pending-index:`);
    expect(markers).toHaveLength(2);
    holds[0]!.resolve();
    await Promise.race([first, second]);
    const remaining = await cache.getKeysByPrefix(`${nodeKey}:pending-index:`);
    expect(remaining).toHaveLength(1);
    expect(
      writes.filter(write => write.key === remaining[0]).every(write => (write.ttl ?? 0) >= 120),
    ).toBe(true);
    holds[1]!.resolve();
    expect(await first).toEqual({ data: { foo: 'bar' } });
    expect(await second).toEqual({ data: { foo: 'bar' } });
  });
});
