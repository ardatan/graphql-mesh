/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { effectiveBucket, rateLimitCacheKey } from './conditional-helpers.js';
import { graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (inactive interface quotas)', () => {
  it('defers an omitted interface variable so the concrete default owns the bucket', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret(tier: String = "iface"): String }
        type Query { user: Node }
        type User implements Node { secret(tier: String = "gold"): String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: { user: () => ({ __typename: 'User' }) },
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
              ttl: 60_000,
              identifier: '{$args.tier}',
              message: 'node denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const run = () =>
      execute({
        schema: s,
        document: parse('query($tier: String) { user { secret(tier: $tier) } }'),
        contextValue: contextFactory(),
      });
    expect(await run()).toEqual({ data: { user: { secret: 'secret-a' } } });
    const goldKey = await rateLimitCacheKey('gold', 'Node.secret');
    const ifaceKey = await rateLimitCacheKey('iface', 'Node.secret');
    expect(await effectiveBucket(cache, goldKey)).toHaveLength(1);
    expect(await cache.get(ifaceKey)).toBeUndefined();
  });

  it('keeps the declared interface ceiling when a concrete field narrows the return', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret(tier: String): String }
        interface Account { profile: Node }
        type Query { account: Account }
        type User implements Node { secret(tier: String): String }
        type UserAccount implements Account { profile: User }
      `,
      resolvers: {
        Account: { __resolveType: () => 'UserAccount' },
        Node: { __resolveType: () => 'User' },
        Query: { account: () => ({ __typename: 'UserAccount' }) },
        UserAccount: { profile: () => ({ __typename: 'User' }) },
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
              ttl: 60_000,
              identifier: 'node-bucket',
              maxFn: () => 1,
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
    const run = async () => {
      const { schema: s, execute, contextFactory } = getEnveloped({});
      return execute({
        schema: s,
        document: parse('{ account { profile { secret(tier: "gold") } } }'),
        contextValue: await contextFactory(),
      });
    };
    expect(await run()).toEqual({
      data: { account: { profile: { secret: 'secret-a' } } },
    });
    const limited = await run();
    expect(limited.errors?.[0]?.message).toBe('node denied');
  });

  it('does not apply an inactive interface quota after a union producer', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        union Search = User
        type Query { iface: Node, search: Search }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Search: { __resolveType: () => 'User' },
        Query: {
          iface: () => ({ __typename: 'User' }),
          search: () => ({ __typename: 'User' }),
        },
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
              max: 0,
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
    const result = await execute({
      schema: s,
      document: parse(`{
        node: iface @skip(if: true) { secret }
        node: search { ... on User { secret } }
      }`),
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({ data: { node: { secret: 'secret-a' } } });
  });

  it('does not keep an inactive interface ceiling on a concrete nested field', async () => {
    using cache = new InMemoryLRUCache();
    await cache.set(await rateLimitCacheKey('node-secret', 'Node.secret'), [Date.now()], {
      ttl: 60,
    });
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        interface Account { profile: Node }
        type User implements Node { secret: String }
        type UserAccount implements Account { profile: User }
        type A { item: Account }
        type B { item: UserAccount }
        union Root = A | B
        type Query { root: Root }
      `,
      resolvers: {
        Root: { __resolveType: () => 'B' },
        Account: { __resolveType: () => 'UserAccount' },
        Node: { __resolveType: () => 'User' },
        Query: { root: () => ({}) },
        A: { item: () => ({}) },
        B: { item: () => ({}) },
        UserAccount: { profile: () => ({}) },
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
              max: 0,
              ttl: 60_000,
              identifier: 'node-secret',
              message: 'node denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse(
        '{ root { ... on A { item { profile { secret } } } ... on B { item { profile { secret } } } } }',
      ),
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({ data: { root: { item: { profile: { secret: 'secret-a' } } } } });
  });
});
