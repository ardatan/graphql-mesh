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

  it('keeps concurrent pending ids on a set-backed cache index', async () => {
    using cache = new InMemoryLRUCache();
    const nodeKey = await rateLimitCacheKey('set-index', 'Query.foo', 120_000);
    const members = new Map<string, Set<string>>();
    const setTtls: number[] = [];
    const wrapped = {
      get: cache.get.bind(cache),
      set: cache.set.bind(cache),
      delete: async (key: string) => {
        members.delete(key);
        return cache.delete(key);
      },
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
      addSetMembers: async (key: string, next: Iterable<string>, options?: { ttl?: number }) => {
        const current = members.get(key) ?? new Set<string>();
        for (const member of next) {
          current.add(member);
        }
        members.set(key, current);
        if (options?.ttl) {
          setTtls.push(options.ttl);
        }
      },
      getSetMembers: async (key: string) => [...(members.get(key) ?? [])],
      removeSetMembers: async (key: string, next: Iterable<string>) => {
        const current = members.get(key);
        if (!current) {
          return;
        }
        for (const member of next) {
          current.delete(member);
        }
      },
    };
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
            cache: wrapped as unknown as InMemoryLRUCache,
            config: [
              {
                type: 'Query',
                field: 'foo',
                max: 5,
                ttl: 120_000,
                identifier: 'set-index',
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
    expect(await wrapped.getSetMembers(`${nodeKey}:pending-index`)).toHaveLength(2);
    expect(setTtls.every(ttl => ttl >= 120)).toBe(true);
    release();
    expect(await first).toEqual({ data: { foo: 'bar' } });
    expect(await second).toEqual({ data: { foo: 'bar' } });
    expect(await wrapped.getSetMembers(`${nodeKey}:pending-index`)).toHaveLength(0);
  });

  it('keeps a failed refund recoverable after the request ends', async () => {
    using cache = new InMemoryLRUCache();
    const aKey = await rateLimitCacheKey('a-bucket', 'A.secret');
    let refundBlocked = true;
    const wrapped = {
      get: cache.get.bind(cache),
      set: async (key: string, value: unknown, options?: { ttl?: number }) => {
        if (refundBlocked && key === `${aKey}:refunds`) {
          throw new Error('refund failed');
        }
        if (
          key !== aKey &&
          !key.startsWith(`${aKey}:`) &&
          Array.isArray(value) &&
          value.length > 0
        ) {
          throw new Error('later cache failed');
        }
        await cache.set(key, value, options);
      },
      delete: cache.delete.bind(cache),
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
    };
    const schema = makeExecutableSchema({
      typeDefs: `
        interface A { secret: String }
        type Query { node: A! }
        type T implements A { secret: String }
      `,
      resolvers: {
        A: { __resolveType: () => 'T' },
        Query: { node: () => ({ __typename: 'T' }) },
        T: { secret: () => 'secret-t' },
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
              type: 'A',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: 'a-bucket',
              message: 'a denied',
            },
            {
              type: 'T',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: 't-bucket',
              message: 't denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const failed = await execute({
      schema: s,
      document: parse('{ node { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(failed.errors?.[0]?.message).toBe('later cache failed');
    const pending = await cache.getKeysByPrefix(`${aKey}:pending:`);
    expect(pending).toHaveLength(1);
    const stored = (await cache.get(pending[0]!)) as { expiresAt: number };
    await cache.set(pending[0]!, { ...stored, expiresAt: Date.now() - 1 }, { ttl: 60 });
    refundBlocked = false;
    const recovered = await execute({
      schema: s,
      document: parse('{ node { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(recovered.errors?.[0]?.message).toBe('later cache failed');
    expect(await effectiveBucket(cache, aKey)).toEqual([]);
  });
});
