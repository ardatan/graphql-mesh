/* eslint-disable import/no-extraneous-dependencies */
import { parse, validate } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (fragment matches)', () => {
  it('a parent Named fragment does not apply Named quota to a child field', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { child: Node }
        interface Named { secret: String }
        type Query { user: Node! }
        type User implements Node & Named { child: Node, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Named: { __resolveType: () => 'User' },
        Query: { user: () => ({ __typename: 'User' }) },
        User: {
          child: () => ({ __typename: 'User' }),
          secret: () => 'secret-a',
        },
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
      document: parse('{ user { ... on Named { child { secret } } } }'),
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({ data: { user: { child: { secret: 'secret-a' } } } });
  });

  it('does not treat the first union member as a guaranteed fragment match', async () => {
    using cache = new InMemoryLRUCache();
    const child = jest.fn((parent: { __typename: string }) =>
      parent.__typename === 'A' ? { __typename: 'X', id: 'x' } : { __typename: 'Y', id: 'y' },
    );
    const schema = makeExecutableSchema({
      typeDefs: `
        union Root = A | B
        interface Node { child: Child }
        interface Child { id: ID!, secret: String }
        type Query { root: Root! }
        type A implements Node { child: X }
        type B implements Node { child: Y }
        type X implements Child { id: ID!, secret: String }
        type Y implements Child { id: ID!, secret: String }
      `,
      resolvers: {
        Root: { __resolveType: () => 'B' },
        Node: { __resolveType: (parent: { __typename: string }) => parent.__typename },
        Child: { __resolveType: (parent: { __typename: string }) => parent.__typename },
        Query: { root: () => ({ __typename: 'B' }) },
        A: { child },
        B: { child },
        Y: { secret: () => 'secret-y' },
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
              type: 'X',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'x denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const document = parse('{ root { ... on Node { child { ... on X { secret } } } } }');
    expect(validate(s, document)).toEqual([]);
    const result = await execute({
      schema: s,
      document,
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({ data: { root: { child: {} } } });
    expect(child).toHaveBeenCalled();
  });

  it('an undeclared field does not inherit the parent type during preflight', async () => {
    using cache = new InMemoryLRUCache();
    const secret = jest.fn(() => 'secret-a');
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Base { secret: String }
        interface HasChild { child: Child }
        union Child = A | B
        type Query { node: Base! }
        type A implements Base & HasChild { secret: String, child: Child }
        type B { child: Child }
      `,
      resolvers: {
        Base: { __resolveType: () => 'A' },
        HasChild: { __resolveType: () => 'A' },
        Child: { __resolveType: (parent: { __typename: string }) => parent.__typename },
        Query: { node: () => ({ __typename: 'A' }) },
        A: {
          secret,
          child: () => ({ __typename: 'B' }),
        },
        B: { child: () => ({ __typename: 'B' }) },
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
              type: 'Base',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'base denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const document = parse('{ node { ... on HasChild { child { ... on Base { secret } } } } }');
    expect(validate(s, document)).toEqual([]);
    const result = await execute({
      schema: s,
      document,
      contextValue: await contextFactory(),
    });
    expect(result.errors?.some(error => error.message === 'base denied')).toBeFalsy();
    expect(result).toEqual({ data: { node: { child: {} } } });
    expect(secret).not.toHaveBeenCalled();
  });

  it('stops early when every HasChild child matches Base', async () => {
    using cache = new InMemoryLRUCache();
    const node = jest.fn(() => ({ __typename: 'A' }));
    const secret = jest.fn(() => 'secret-a');
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Base { secret: String }
        interface HasChild { child: Base }
        type Query { node: Base! }
        type A implements Base & HasChild { secret: String, child: Base }
      `,
      resolvers: {
        Base: { __resolveType: () => 'A' },
        HasChild: { __resolveType: () => 'A' },
        Query: { node },
        A: {
          secret,
          child: () => ({ __typename: 'A' }),
        },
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
              type: 'Base',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'base denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const document = parse('{ node { ... on HasChild { child { ... on Base { secret } } } } }');
    expect(validate(s, document)).toEqual([]);
    const result = await execute({
      schema: s,
      document,
      contextValue: await contextFactory(),
    });
    expect(result.errors?.[0]?.message).toBe('base denied');
    expect(result.data).toBeUndefined();
    expect(node).not.toHaveBeenCalled();
    expect(secret).not.toHaveBeenCalled();
  });

  it('ignores an inactive interface candidate after a concrete producer', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { iface: Node, concrete: User }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          iface: () => ({ __typename: 'User' }),
          concrete: () => ({ __typename: 'User' }),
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
        node: concrete { secret }
      }`),
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({ data: { node: { secret: 'secret-a' } } });
  });
});
