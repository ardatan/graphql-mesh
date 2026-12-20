/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { effectiveBucket, rateLimitCacheKey } from './conditional-helpers.js';
import { graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (ceiling refunds)', () => {
  it('refunds a parent-dependent admit after a refused preview', async () => {
    using cache = new InMemoryLRUCache();
    const nodeKey = await rateLimitCacheKey('u1', 'Node.secret');
    let nodeGets = 0;
    const wrapped = {
      get: async (key: string) => {
        if (key === nodeKey) {
          nodeGets += 1;
          if (nodeGets === 1) {
            return [Date.now()];
          }
          // Capacity returns after the refused preview and before the
          // accounting write.
          await cache.set(nodeKey, [], { ttl: 60 });
        }
        return cache.get(key);
      },
      set: cache.set.bind(cache),
      delete: cache.delete.bind(cache),
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
    };
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { id: ID!, secret: String }
        type Query { node: Node! }
        type User implements Node { id: ID!, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: { node: () => ({ __typename: 'User', id: 'u1' }) },
        User: { secret: () => 'secret-a' },
      },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          cache: wrapped as InMemoryLRUCache,
          config: [
            {
              type: 'Node',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'node denied',
            },
            {
              type: 'User',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: 'user-bucket',
              message: 'user denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const denied = await execute({
      schema: s,
      document: parse('{ node { ... on User { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(denied.errors?.[0]?.message).toBe('node denied');
    expect(await effectiveBucket(cache, nodeKey)).toEqual([]);
  });

  it('settles later shared keys when one refund throws', async () => {
    using cache = new InMemoryLRUCache();
    const aKey = await rateLimitCacheKey('a-bucket', 'A.secret');
    const bKey = await rateLimitCacheKey('b-bucket', 'B.secret');
    let aRefundFailed = false;
    const wrapped = {
      get: cache.get.bind(cache),
      set: async (key: string, value: unknown, options?: { ttl?: number }) => {
        if (
          key !== aKey &&
          key !== bKey &&
          key !== `${aKey}:refunds` &&
          key !== `${bKey}:refunds` &&
          Array.isArray(value) &&
          value.length > 0
        ) {
          throw new Error('user cache failed');
        }
        if (key === `${aKey}:refunds`) {
          aRefundFailed = true;
          throw new Error('refund failed');
        }
        await cache.set(key, value, options);
      },
      delete: cache.delete.bind(cache),
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
    };
    const schema = makeExecutableSchema({
      typeDefs: `
        interface A { id: ID!, secret: String }
        interface B { id: ID!, secret: String }
        type Query { node: B! }
        type T implements A & B { id: ID!, secret: String }
      `,
      resolvers: {
        A: { __resolveType: () => 'T' },
        B: { __resolveType: () => 'T' },
        Query: { node: () => ({ __typename: 'T', id: 't1' }) },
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
              type: 'B',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: 'b-bucket',
              message: 'b denied',
            },
            {
              type: 'T',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 't denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const failed = await execute({
      schema: s,
      document: parse('{ node { ... on A { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(failed.errors?.[0]?.message).toBe('user cache failed');
    expect(aRefundFailed).toBe(true);
    expect(await effectiveBucket(cache, bKey)).toEqual([]);
  });

  it('keeps a peer admission when a portable refund races the next write', async () => {
    using cache = new InMemoryLRUCache();
    const nodeKey = await rateLimitCacheKey('node-bucket', 'Node.secret');
    const userKey = await rateLimitCacheKey('user-bucket', 'User.secret');
    const peerStamp = Date.now();
    const wrapped = {
      get: cache.get.bind(cache),
      set: async (key: string, value: unknown, options?: { ttl?: number }) => {
        if (key === userKey && Array.isArray(value) && value.length > 0) {
          throw new Error('user cache failed');
        }
        if (key === `${nodeKey}:refunds`) {
          const current = ((await cache.get(nodeKey)) as number[] | undefined) ?? [];
          await cache.set(nodeKey, [...current, peerStamp], options);
        }
        await cache.set(key, value, options);
      },
      delete: cache.delete.bind(cache),
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
    };
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { id: ID!, secret: String }
        type Query { node: Node! }
        type User implements Node { id: ID!, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: { node: () => ({ __typename: 'User', id: 'u1' }) },
        User: { secret: () => 'secret-a' },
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
              type: 'Node',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: 'node-bucket',
              message: 'node denied',
            },
            {
              type: 'User',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: 'user-bucket',
              message: 'user denied',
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
    expect(failed.errors?.[0]?.message).toBe('user cache failed');
    expect(
      (((await cache.get(nodeKey)) as Array<number | { t: number }> | undefined) ?? []).map(
        entry => (typeof entry === 'number' ? entry : entry.t),
      ),
    ).toContain(peerStamp);
  });
});
