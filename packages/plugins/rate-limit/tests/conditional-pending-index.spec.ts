/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { effectiveBucket, rateLimitCacheKey } from './conditional-helpers.js';
import { graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (pending index)', () => {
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

  it('keeps a pending id added while another instance drops the last index member', async () => {
    using cache = new InMemoryLRUCache();
    const nodeKey = await rateLimitCacheKey('drop-race', 'Query.foo');
    const members = new Map<string, Set<string>>();
    let releaseEmptyRead!: () => void;
    const emptyReadGate = new Promise<void>(resolve => {
      releaseEmptyRead = resolve;
    });
    let sawEmptyRead!: () => void;
    const emptyRead = new Promise<void>(resolve => {
      sawEmptyRead = resolve;
    });
    let pauseEmptyRead = false;
    let removedMember = false;
    const wrapped = {
      get: cache.get.bind(cache),
      set: cache.set.bind(cache),
      delete: async (key: string) => {
        members.delete(key);
        return cache.delete(key);
      },
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
      addSetMembers: async (key: string, next: Iterable<string>) => {
        const current = members.get(key) ?? new Set<string>();
        for (const member of next) {
          current.add(member);
        }
        members.set(key, current);
      },
      getSetMembers: async (key: string) => {
        const current = [...(members.get(key) ?? [])];
        if (
          pauseEmptyRead &&
          removedMember &&
          key === `${nodeKey}:pending-index` &&
          current.length === 0
        ) {
          pauseEmptyRead = false;
          sawEmptyRead();
          await emptyReadGate;
        }
        return current;
      },
      removeSetMembers: async (key: string, next: Iterable<string>) => {
        const current = members.get(key);
        if (!current) {
          return;
        }
        for (const member of next) {
          current.delete(member);
        }
        removedMember = true;
      },
    };
    const schema = makeExecutableSchema({
      typeDefs: 'type Query { foo: String }',
      resolvers: { Query: { foo: () => 'bar' } },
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
              max: 1,
              ttl: 60_000,
              identifier: 'drop-race',
              message: 'foo denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    pauseEmptyRead = true;
    const first = execute({
      schema: s,
      document: parse('{ foo }'),
      contextValue: await contextFactory(),
    });
    await emptyRead;
    const stamp = Date.now();
    await cache.set(nodeKey, [stamp, stamp + 1], { ttl: 60 });
    await cache.set(
      `${nodeKey}:pending:peer`,
      {
        receipt: {
          cacheKey: nodeKey,
          bucket: 'drop-race',
          windowMs: 60_000,
          timestamp: stamp + 1,
          cost: 1,
          pendingId: 'peer',
        },
        expiresAt: Date.now() - 1,
      },
      { ttl: 60 },
    );
    members.set(`${nodeKey}:pending-index`, new Set(['peer']));
    releaseEmptyRead();
    expect(await first).toEqual({ data: { foo: 'bar' } });
    expect(await wrapped.getSetMembers(`${nodeKey}:pending-index`)).toEqual(['peer']);
    const recovered = await execute({
      schema: s,
      document: parse('{ foo }'),
      contextValue: await contextFactory(),
    });
    expect(recovered.errors?.[0]?.message).toBe('foo denied');
    expect(await cache.get(`${nodeKey}:pending:peer`)).toBeUndefined();
    expect(await effectiveBucket(cache, nodeKey)).toHaveLength(2);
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
