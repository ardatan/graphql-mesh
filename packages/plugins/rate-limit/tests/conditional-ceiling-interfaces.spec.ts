/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { effectiveBucket, rateLimitCacheKey } from './conditional-helpers.js';
import { graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (interface ceiling previews)', () => {
  it('a refunded preview admission is not reused by the next list item', async () => {
    using cache = new InMemoryLRUCache();
    const nodeKey = await rateLimitCacheKey('node-preview', 'Node.secret');
    let nodeReads = 0;
    const wrapped = {
      get: async (key: string) => {
        // The first Node preview sees a full bucket. The consume that follows
        // sees capacity again, so that unexpected admit must be refunded
        // without leaving a reusable admission.
        if (key === nodeKey && nodeReads === 0) {
          nodeReads += 1;
          return [Date.now()];
        }
        if (key === nodeKey) {
          nodeReads += 1;
        }
        return cache.get(key);
      },
      set: cache.set.bind(cache),
      delete: cache.delete.bind(cache),
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
    };
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node!]! }
        type A implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'A' },
        Query: { nodes: () => [{ __typename: 'A' }, { __typename: 'A' }] },
        A: { secret: () => 'secret-a' },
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
              identifier: 'node-preview',
              message: 'node denied',
            },
            {
              type: 'A',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: 'concrete-preview',
              message: 'concrete limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const first = await execute({
      schema: s,
      document: parse('{ nodes { ... on A { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(first.errors?.some(error => error.message === 'node denied')).toBe(true);
    expect(
      first.data?.nodes?.some((item: { secret?: string } | null) => item?.secret === 'secret-a'),
    ).toBe(true);
    const later = await execute({
      schema: s,
      document: parse('{ nodes { ... on A { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(later.errors?.[0]?.message).toBe('node denied');
    expect(nodeReads).toBeGreaterThan(1);
  });

  it('counts an interface preflight rejection toward the next window', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { node: Node! }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: { node: () => ({ __typename: 'User' }) },
        User: { secret: () => 'secret-a' },
      },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          cache,
          config: [
            {
              type: 'Node',
              field: 'secret',
              max: 1,
              ttl: 180,
              identifier: 'iface-reject',
              message: 'node denied',
            },
            {
              type: 'User',
              field: 'secret',
              max: 5,
              ttl: 180,
              identifier: 'user-reject',
              message: 'user denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const first = await execute({
      schema: s,
      document: parse('{ node { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(first.data).toEqual({ node: { secret: 'secret-a' } });
    await new Promise(resolve => setTimeout(resolve, 120));
    const rejected = await execute({
      schema: s,
      document: parse('{ node { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(rejected.errors?.[0]?.message).toBe('node denied');
    // The first hit has expired, but the rejected attempt is still inside the window.
    await new Promise(resolve => setTimeout(resolve, 100));
    const afterExpiry = await execute({
      schema: s,
      document: parse('{ node { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(afterExpiry.errors?.[0]?.message).toBe('node denied');
  });

  it('does not debit one interface ceiling when another interface refuses', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface A { secret: String }
        interface B { secret: String }
        type Query { node: B! }
        type T implements A & B { secret: String }
      `,
      resolvers: {
        B: { __resolveType: () => 'T' },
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
          cache,
          config: [
            {
              type: 'A',
              field: 'secret',
              max: 0,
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
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const denied = await execute({
      schema: s,
      document: parse('{ node { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(denied.errors?.[0]?.message).toBe('a denied');
    const later = await execute({
      schema: s,
      document: parse('{ node { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(later.errors?.[0]?.message).toBe('a denied');
    const bKey = await rateLimitCacheKey('b-bucket', 'B.secret');
    expect(await cache.get(bKey)).toBeUndefined();
  });

  it('refunds an earlier ceiling debit when a later check throws', async () => {
    using cache = new InMemoryLRUCache();
    const nodeKey = await rateLimitCacheKey('throw-node', 'Node.secret');
    const wrapped = {
      get: cache.get.bind(cache),
      set: async (key: string, value: unknown, options?: { ttl?: number }) => {
        if (
          key !== nodeKey &&
          key !== `${nodeKey}:refunds` &&
          Array.isArray(value) &&
          value.length > 0
        ) {
          throw new Error('concrete cache failed');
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
              identifier: 'throw-node',
              message: 'node denied',
            },
            {
              type: 'User',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: '{$this.id}',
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
    expect(failed.errors?.[0]?.message).toBe('concrete cache failed');
    expect(await effectiveBucket(cache, nodeKey)).toEqual([]);
  });
});
