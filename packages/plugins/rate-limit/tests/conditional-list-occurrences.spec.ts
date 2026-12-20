/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (list occurrences)', () => {
  it('a rejected list item promise leaves successful siblings', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node]! }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          nodes: () => [
            Promise.reject(new Error('bad item')),
            Promise.resolve({ __typename: 'User' }),
          ],
        },
        User: { secret: () => 'secret-b' },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse('{ nodes { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(result.data).toEqual({ nodes: [null, { secret: 'secret-b' }] });
    expect(result.errors?.[0]?.path).toEqual(['nodes', 0]);
  });

  it('resolves the same object separately for each list occurrence', async () => {
    using cache = new InMemoryLRUCache();
    const shared = { id: 'same' };
    let calls = 0;
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node!]! }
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
        Query: { nodes: () => [shared, shared] },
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
      document: parse('{ nodes { ... on User { secret } ... on Admin { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(calls).toBe(2);
    expect(result).toEqual({
      data: {
        nodes: [{ secret: 'user-secret' }, { secret: 'admin-secret' }],
      },
    });
  });

  it('keeps list occurrence types when promised items finish out of order', async () => {
    using cache = new InMemoryLRUCache();
    const shared = { id: 'same' };
    let calls = 0;
    let releaseSlow!: () => void;
    const slow = new Promise<void>(resolve => {
      releaseSlow = resolve;
    });
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node!]! }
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
        Query: {
          nodes: () => [slow.then(() => shared), Promise.resolve(shared)],
        },
        User: { secret: () => 'user-secret' },
        Admin: { secret: () => 'admin-secret' },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const pending = execute({
      schema: s,
      document: parse('{ nodes { ... on User { secret } ... on Admin { secret } } }'),
      contextValue: await contextFactory(),
    });
    releaseSlow();
    const result = await pending;
    expect(calls).toBe(2);
    expect(result).toEqual({
      data: {
        nodes: [{ secret: 'user-secret' }, { secret: 'admin-secret' }],
      },
    });
  });

  it('treats a sparse list hole as a missing item', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node]! }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          nodes: () => {
            const items: Array<{ __typename: string } | undefined> = [];
            items[1] = { __typename: 'User' };
            return items;
          },
        },
        User: { secret: () => 'secret-b' },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse('{ nodes { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(result.data).toEqual({ nodes: [null, { secret: 'secret-b' }] });
  });

  it('passes the original source to field resolvers and isTypeOf', async () => {
    using cache = new InMemoryLRUCache();
    class Account {
      #secret = 'secret-a';
      get secret() {
        return this.#secret;
      }
    }
    const account = new Account();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { node: Node! }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Query: { node: () => account },
        User: {
          secret: parent => parent.secret,
        },
      },
    });
    (schema.getType('User') as { isTypeOf?: (value: unknown) => boolean }).isTypeOf = value =>
      value === account;
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse('{ node { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({ data: { node: { secret: 'secret-a' } } });
  });

  it('keeps fallback typeResolver decisions separate for each list occurrence', async () => {
    using cache = new InMemoryLRUCache();
    const shared = { id: 'same' };
    let calls = 0;
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node!]! }
        type User implements Node { secret: String }
        type Admin implements Node { secret: String }
      `,
      resolvers: {
        Query: { nodes: () => [shared, shared] },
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
      document: parse('{ nodes { ... on User { secret } ... on Admin { secret } } }'),
      contextValue: await contextFactory(),
      typeResolver: () => {
        calls += 1;
        return calls === 1 ? 'User' : 'Admin';
      },
    });
    expect(calls).toBe(2);
    expect(result).toEqual({
      data: {
        nodes: [{ secret: 'user-secret' }, { secret: 'admin-secret' }],
      },
    });
  });
});
