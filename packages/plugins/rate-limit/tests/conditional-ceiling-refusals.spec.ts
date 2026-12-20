/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { rateLimitCacheKey } from './conditional-helpers.js';
import { graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (ceiling refusals)', () => {
  it('a concrete refusal does not debit a parent-dependent interface ceiling', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { id: ID!, secret: String }
        type Query { a: Node!, b: Node! }
        type A implements Node { id: ID!, secret: String }
        type B implements Node { id: ID!, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: (parent: { __typename: string }) => parent.__typename },
        Query: {
          a: () => ({ __typename: 'A', id: 'same' }),
          b: () => ({ __typename: 'B', id: 'same' }),
        },
        A: { secret: () => 'secret-a' },
        B: { secret: () => 'secret-b' },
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
              identifier: '{$this.id}',
              message: 'node denied',
            },
            {
              type: 'A',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'concrete denied',
            },
            {
              type: 'B',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'b limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const denied = await execute({
      schema: s,
      document: parse('{ a { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(denied.errors?.[0]?.message).toBe('concrete denied');
    const allowed = await execute({
      schema: s,
      document: parse('{ b { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(allowed).toEqual({ data: { b: { secret: 'secret-b' } } });
  });

  it('a concrete refusal does not debit a static interface quota', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { a: Node!, b: Node! }
        type A implements Node { secret: String }
        type B implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: (parent: { __typename: string }) => parent.__typename },
        Query: {
          a: () => ({ __typename: 'A' }),
          b: () => ({ __typename: 'B' }),
        },
        A: { secret: () => 'secret-a' },
        B: { secret: () => 'secret-b' },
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
              identifier: '{context.userId}',
              message: 'node denied',
            },
            {
              type: 'A',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'concrete denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const denied = await execute({
      schema: s,
      document: parse('{ a { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(denied.errors?.[0]?.message).toBe('concrete denied');
    const allowed = await execute({
      schema: s,
      document: parse('{ b { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(allowed).toEqual({ data: { b: { secret: 'secret-b' } } });
  });

  it('a rejected parent-dependent attempt stays in the bucket', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        type Query { user: User! }
        type User { id: ID!, secret: String }
      `,
      resolvers: {
        Query: { user: () => ({ id: 'a' }) },
        User: { secret: () => 'secret' },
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
              type: 'User',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'user limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const run = async () =>
      execute({
        schema: s,
        document: parse('{ user { secret } }'),
        contextValue: await contextFactory(),
      });
    expect(await run()).toEqual({ data: { user: { secret: 'secret' } } });
    expect((await run()).errors?.[0]?.message).toBe('user limited');
    const keys = (await cache.getKeysByPrefix('rate-limit:')).filter(
      key => !key.endsWith(':pending-index') && !key.includes(':pending:'),
    );
    const stamps = ((await cache.get(keys[0]!)) as unknown[] | undefined) ?? [];
    expect(stamps.length).toBeGreaterThan(1);
  });

  it('does not keep a concrete debit when the interface ceiling refuses', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { id: ID!, secret: String }
        type Query { user: Node! }
        type User implements Node { id: ID!, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: { user: () => ({ __typename: 'User', id: 'u1' }) },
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
              identifier: '{$this.id}',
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
    const denied = await execute({
      schema: s,
      document: parse('{ user { ... on User { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(denied.errors?.[0]?.message).toBe('node denied');
    const userKey = await rateLimitCacheKey('user-bucket', 'User.secret');
    expect(await cache.get(userKey)).toBeUndefined();
  });
});
