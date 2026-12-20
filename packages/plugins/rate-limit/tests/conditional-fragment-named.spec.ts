/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (named fragment quotas)', () => {
  it('later exclusive interface fragments do not hide the executed interface quota', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        interface Other { secret: String }
        union Root = A | B
        type Query { root: Root! }
        type A { item: Node }
        type B { item: Other }
        type User implements Node & Other { secret: String }
      `,
      resolvers: {
        Root: { __resolveType: () => 'A' },
        Node: { __resolveType: () => 'User' },
        Other: { __resolveType: () => 'User' },
        Query: { root: () => ({ __typename: 'A', item: { __typename: 'User' } }) },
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
              identifier: '{context.userId}',
              message: 'node limited',
            },
            {
              type: 'Other',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'other limited',
            },
            {
              type: 'User',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'concrete limited',
            },
          ],
        }),
      ],
    });
    const run = async () => {
      const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
      return execute({
        schema: s,
        document: parse('{ root { ... on A { item { secret } } ... on B { item { secret } } } }'),
        contextValue: await contextFactory(),
      });
    };
    expect(await run()).toEqual({ data: { root: { item: { secret: 'secret-a' } } } });
    const limited = await run();
    expect(limited.errors?.[0]?.message).toBe('node limited');
  });

  it('composite fields under an active Named fragment still consume that quota', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { id: ID! }
        interface Named { profile: Profile }
        type Profile { label: String }
        type Query { user: Node! }
        type User implements Node & Named { id: ID!, profile: Profile }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Named: { __resolveType: () => 'User' },
        Query: { user: () => ({ __typename: 'User', id: 'a' }) },
        User: { profile: () => ({ label: 'a' }) },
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
              type: 'Named',
              field: 'profile',
              max: 1,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'named limited',
            },
            {
              type: 'User',
              field: 'profile',
              max: 5,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'concrete limited',
            },
          ],
        }),
      ],
    });
    const run = async () => {
      const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
      return execute({
        schema: s,
        document: parse('{ user { ... on Named { profile { label } } } }'),
        contextValue: await contextFactory(),
      });
    };
    expect(await run()).toEqual({ data: { user: { profile: { label: 'a' } } } });
    expect((await run()).errors?.[0]?.message).toBe('named limited');
  });

  it('an inactive named fragment occurrence does not apply its interface quota', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        interface Named { secret: String }
        type Query { user: Node! }
        type User implements Node & Named { secret: String }
        type Cat implements Node & Named { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Named: { __resolveType: () => 'User' },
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
              type: 'Named',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'named denied',
            },
            {
              type: 'User',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'concrete limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const result = await execute({
      schema: s,
      document: parse(`
        query {
          user {
            ... on Cat { ...Secret }
            ...Fields
          }
        }
        fragment Fields on Node { secret }
        fragment Secret on Named { secret }
      `),
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({ data: { user: { secret: 'secret-a' } } });
  });

  it('an iterable list still applies a Named fragment ceiling', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        interface Named { secret: String }
        type Query { nodes: [Node!]! }
        type User implements Node & Named { secret: String }
        type Plain implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: (parent: { __typename: string }) => parent.__typename },
        Named: { __resolveType: () => 'User' },
        Query: {
          nodes: function* () {
            yield { __typename: 'User' };
          },
        },
        User: { secret: () => 'secret' },
        Plain: { secret: () => 'plain' },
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
              type: 'Named',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'named denied',
            },
            {
              type: 'User',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'user limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const result = await execute({
      schema: s,
      document: parse('{ nodes { ... on Named { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(result.errors?.[0]?.message).toBe('named denied');
    expect(result.data).toEqual({ nodes: [{ secret: null }] });
  });
});
