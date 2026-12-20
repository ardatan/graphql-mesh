/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (abstract type decisions)', () => {
  it('reuses one abstract type decision for recording and completion', async () => {
    using cache = new InMemoryLRUCache();
    let calls = 0;
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { user: Node! }
        type User implements Node { secret: String }
        type Admin implements Node { secret: String }
      `,
      resolvers: {
        Node: {
          __resolveType: () => {
            calls += 1;
            return calls === 1 ? 'User' : 'Admin';
          },
        },
        Query: { user: () => ({ id: 'a' }) },
        User: { secret: () => 'user-secret' },
        Admin: { secret: () => 'admin-secret' },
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
              max: 5,
              ttl: 60_000,
              identifier: '{context.userId}',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const result = await execute({
      schema: s,
      document: parse('{ user { ... on User { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({ data: { user: { secret: 'user-secret' } } });
    expect(calls).toBe(1);
  });

  it('resolveType can differ for the same object on two fields', async () => {
    using cache = new InMemoryLRUCache();
    const shared = { id: 'same' };
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { primary: Node!, secondary: Node! }
        type User implements Node { secret: String }
        type Admin implements Node { secret: String }
      `,
      resolvers: {
        Node: {
          __resolveType: (_value: unknown, _context: unknown, info: { fieldName: string }) =>
            info.fieldName === 'secondary' ? 'Admin' : 'User',
        },
        Query: {
          primary: () => shared,
          secondary: () => shared,
        },
        User: { secret: () => 'user-secret' },
        Admin: { secret: () => 'admin-secret' },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse(
        '{ primary { ... on User { secret } } secondary { ... on Admin { secret } } }',
      ),
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({
      data: {
        primary: { secret: 'user-secret' },
        secondary: { secret: 'admin-secret' },
      },
    });
  });

  it('a list item type error leaves successful siblings', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node]! }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: {
          __resolveType: (parent: { __typename?: string }) => {
            if (!parent.__typename) {
              throw new Error('bad item');
            }
            return parent.__typename;
          },
        },
        Query: {
          nodes: () => [{}, { __typename: 'User' }],
        },
        User: { secret: () => 'secret-b' },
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
              max: 5,
              ttl: 60_000,
              identifier: '{context.userId}',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const result = await execute({
      schema: s,
      document: parse('{ nodes { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(result.data).toEqual({ nodes: [null, { secret: 'secret-b' }] });
    expect(result.errors?.[0]?.path).toEqual(['nodes', 0]);
  });

  it('keeps separate type decisions for the same object under two list parents', async () => {
    using cache = new InMemoryLRUCache();
    const shared = { id: 'same' };
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { rows: [Row!]! }
        type Row { node: Node }
        type User implements Node { secret: String }
        type Admin implements Node { secret: String }
      `,
      resolvers: {
        Node: {
          __resolveType: (
            _value: unknown,
            _context: unknown,
            info: { path: { key: string | number; prev?: unknown } },
          ) => {
            let current: { key: string | number; prev?: unknown } | undefined = info.path;
            let index: number | undefined;
            while (current) {
              if (typeof current.key === 'number') {
                index = current.key;
              }
              current = current.prev as typeof current;
            }
            return index === 1 ? 'Admin' : 'User';
          },
        },
        Query: { rows: () => [{ node: shared }, { node: shared }] },
        User: { secret: () => 'user-secret' },
        Admin: { secret: () => 'admin-secret' },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse('{ rows { node { ... on User { secret } ... on Admin { secret } } } }'),
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({
      data: {
        rows: [{ node: { secret: 'user-secret' } }, { node: { secret: 'admin-secret' } }],
      },
    });
  });

  it('replays the first synchronous type error instead of resolving again', async () => {
    using cache = new InMemoryLRUCache();
    let calls = 0;
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node]! }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: {
          __resolveType: (parent: { __typename?: string }) => {
            if (!parent.__typename) {
              calls += 1;
              if (calls === 1) {
                throw new Error('first type failure');
              }
              return 'User';
            }
            return parent.__typename;
          },
        },
        Query: { nodes: () => [{}, { __typename: 'User' }] },
        User: { secret: () => 'secret-b' },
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
              max: 5,
              ttl: 60_000,
              identifier: '{context.userId}',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const result = await execute({
      schema: s,
      document: parse('{ nodes { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(result.data).toEqual({ nodes: [null, { secret: 'secret-b' }] });
    expect(result.errors?.[0]?.message).toBe('first type failure');
    expect(calls).toBe(1);
  });
});
