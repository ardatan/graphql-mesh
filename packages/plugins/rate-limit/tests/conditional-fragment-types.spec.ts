/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { directiveSDL, graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (type-conditioned fragments)', () => {
  it('does not charge a type-conditioned fragment before the runtime type is known', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        ${directiveSDL}
        interface Pet {
          name: String!
          secret: String
            @rateLimit(max: 1, window: "1m", identifier: "{$context.userId}", message: "limited")
        }
        type Query { pet: Pet! }
        type Dog implements Pet {
          name: String!
          secret: String
        }
        type Cat implements Pet {
          name: String!
          secret: String
        }
      `,
      resolvers: {
        Pet: { __resolveType: () => 'Cat' },
        Query: { pet: () => ({ __typename: 'Cat', name: 'c', secret: 's' }) },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const run = async () => {
      const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
      return execute({
        schema: s,
        document: parse('{ pet { ... on Dog { secret } name } }'),
        contextValue: await contextFactory(),
      });
    };
    expect(await run()).toEqual({ data: { pet: { name: 'c' } } });
    expect(await run()).toEqual({ data: { pet: { name: 'c' } } });
  });

  it('narrower interface fragments still consume that interface quota', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { id: ID!, secret: String }
        interface Named { secret: String }
        type Query { user: Node! }
        type User implements Node & Named { id: ID!, secret: String }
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
              max: 1,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'named limited',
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
        document: parse('{ user { ... on Named { secret } } }'),
        contextValue: await contextFactory(),
      });
    };
    expect(await run()).toEqual({ data: { user: { secret: 'secret-a' } } });
    const limited = await run();
    expect(limited.errors?.[0]?.message).toBe('named limited');
  });

  it('does not coerce arguments on an inactive type-conditioned fragment', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Pet { name: String! }
        type Query { pet: Pet! }
        type Dog implements Pet { name: String!, secret(id: ID! = "x"): String }
        type Cat implements Pet { name: String! }
      `,
      resolvers: {
        Pet: { __resolveType: () => 'Cat' },
        Query: { pet: () => ({ __typename: 'Cat', name: 'c' }) },
      },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          cache,
          config: [{ type: 'Dog', field: 'secret', max: 1, ttl: 60_000, identifier: 'x' }],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse('query($id: ID) { pet { name ... on Dog { secret(id: $id) } } }'),
      variableValues: { id: null },
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({ data: { pet: { name: 'c' } } });
  });

  it('reused execute args charge a deferred type-conditioned field again', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Pet { name: String! }
        type Query { pet: Pet! }
        type Dog implements Pet { name: String!, secret: String }
        type Cat implements Pet { name: String! }
      `,
      resolvers: {
        Pet: { __resolveType: () => 'Dog' },
        Query: { pet: () => ({ __typename: 'Dog', name: 'd' }) },
        Dog: { secret: () => 'secret-d' },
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
              type: 'Dog',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'dog limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const args = {
      schema: s,
      document: parse('{ pet { ... on Dog { secret } } }'),
      contextValue: await contextFactory(),
    };
    expect(await execute(args)).toEqual({ data: { pet: { secret: 'secret-d' } } });
    const limited = await execute(args);
    expect(limited.errors?.[0]?.message).toBe('dog limited');
  });

  it('inactive nested interface fragments do not apply that interface quota', async () => {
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
        Cat: { secret: () => 'secret-c' },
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
    const inactive = await execute({
      schema: s,
      document: parse('{ user { secret ... on Cat { ... on Named { secret } } } }'),
      contextValue: await contextFactory(),
    });
    expect(inactive).toEqual({ data: { user: { secret: 'secret-a' } } });
    const active = await execute({
      schema: s,
      document: parse('{ user { ... on Named { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(active.errors?.[0]?.message).toBe('named denied');
  });
});
