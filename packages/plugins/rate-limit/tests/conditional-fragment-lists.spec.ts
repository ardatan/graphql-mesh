/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (fragment list ceilings)', () => {
  it('list items keep the interface quota of the branch that produced each item', async () => {
    using cache = new InMemoryLRUCache();
    let releaseB: (() => void) | undefined;
    const aRecorded = new Promise<void>(resolve => {
      releaseB = resolve;
    });
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        interface Other { secret: String }
        union Root = A | B
        type Query { items: [Root!]! }
        type A { item: Node }
        type B { item: Other }
        type User implements Node & Other { id: ID!, secret: String }
      `,
      resolvers: {
        Root: {
          __resolveType: (parent: { __typename: string }) => parent.__typename,
        },
        Node: { __resolveType: () => 'User' },
        Other: { __resolveType: () => 'User' },
        Query: {
          items: () => [{ __typename: 'A' }, { __typename: 'B' }],
        },
        A: {
          item: async () => {
            releaseB?.();
            return { __typename: 'User', id: 'a' };
          },
        },
        B: {
          item: async () => {
            await aRecorded;
            return { __typename: 'User', id: 'b' };
          },
        },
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
              type: 'Node',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'node denied',
            },
            {
              type: 'Other',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'other limited',
            },
            {
              type: 'User',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'concrete limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse('{ items { ... on A { item { secret } } ... on B { item { secret } } } }'),
      contextValue: await contextFactory(),
    });
    expect(result.data).toEqual({
      items: [{ item: { secret: null } }, { item: { secret: 'secret' } }],
    });
    expect(result.errors?.[0]?.message).toBe('node denied');
  });

  it('interface list results keep the executed interface for each element', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        interface Other { secret: String }
        union Root = A | B
        type Query { items: [Root!]! }
        type A { entries: [Node!] }
        type B { entries: [Other!] }
        type User implements Node & Other { id: ID!, secret: String }
      `,
      resolvers: {
        Root: { __resolveType: (parent: { __typename: string }) => parent.__typename },
        Node: { __resolveType: () => 'User' },
        Other: { __resolveType: () => 'User' },
        Query: { items: () => [{ __typename: 'A' }, { __typename: 'B' }] },
        A: { entries: () => [{ __typename: 'User', id: 'a' }] },
        B: { entries: () => [{ __typename: 'User', id: 'b' }] },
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
              type: 'Node',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'node denied',
            },
            {
              type: 'Other',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'other limited',
            },
            {
              type: 'User',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'concrete limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse(
        '{ items { ... on A { entries { secret } } ... on B { entries { secret } } } }',
      ),
      contextValue: await contextFactory(),
    });
    expect(result.data).toEqual({
      items: [{ entries: [{ secret: null }] }, { entries: [{ secret: 'secret' }] }],
    });
    expect(result.errors?.[0]?.message).toBe('node denied');
  });

  it('nested list elements keep their own runtime type for interface ceilings', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { grid: [[Node!]!]! }
        type User implements Node { id: ID!, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: { grid: () => [[{ __typename: 'User', id: 'a' }]] },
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
              max: 5,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'concrete limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse('{ grid { ... on User { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(result.data).toEqual({ grid: [[{ secret: null }]] });
    expect(result.errors?.[0]?.message).toBe('node denied');
  });

  it('merged parent selections keep an earlier interface fragment ceiling', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { id: ID!, secret: String }
        interface Named { secret: String }
        type Query { user: Node! }
        type User implements Node & Named { id: ID!, secret: String }
        type Cat implements Node { id: ID!, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Named: { __resolveType: () => 'User' },
        Query: { user: () => ({ __typename: 'User', id: 'a' }) },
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
      document: parse('{ user { ... on Named { secret } } user { id } }'),
      contextValue: await contextFactory(),
    });
    expect(result.data).toEqual({ user: { secret: null, id: 'a' } });
    expect(result.errors?.[0]?.message).toBe('named denied');
  });
});
