/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { directiveSDL, graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (interface preflight)', () => {
  it('stops an exhausted nested interface quota before the parent resolver runs', async () => {
    using cache = new InMemoryLRUCache();
    const user = jest.fn(() => ({ __typename: 'User', id: 'a' }));
    const secret = jest.fn(() => 'secret-a');
    const schema = makeExecutableSchema({
      typeDefs: `
        ${directiveSDL}
        interface Node {
          id: ID!
          secret: String
            @rateLimit(max: 1, window: "1m", identifier: "{$context.userId}", message: "limited")
        }
        type Query { user: Node! }
        type User implements Node {
          id: ID!
          secret: String
        }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: { user },
        User: { secret },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const run = async () => {
      const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
      return execute({
        schema: s,
        document: parse('{ user { secret } }'),
        contextValue: await contextFactory(),
      });
    };
    expect(await run()).toEqual({ data: { user: { secret: 'secret-a' } } });
    expect(user).toHaveBeenCalledTimes(1);
    const limited = await run();
    expect(limited.errors?.[0]?.message).toBe('limited');
    expect(user).toHaveBeenCalledTimes(1);
    expect(secret).toHaveBeenCalledTimes(1);
  });

  it('inherited interface rules interpolate the owning interface type', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { id: ID!, secret: String }
        type Query { user: Node! }
        type User implements Node { id: ID!, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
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
              type: 'Node',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: '{type.name}:{context.userId}',
              message: 'limited',
            },
          ],
        }),
      ],
    });
    const run = async () => {
      const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
      return execute({
        schema: s,
        document: parse('{ user { secret } }'),
        contextValue: await contextFactory(),
      });
    };
    expect(await run()).toEqual({ data: { user: { secret: 'secret-a' } } });
    expect(await cache.getKeysByPrefix('rate-limit:')).toHaveLength(1);
    const limited = await run();
    expect(limited.errors?.[0]?.message).toBe('limited');
  });

  it('defers abstract preflight when the rule depends on executed argument defaults', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret(tier: String = "free"): String }
        type Query { user: Node! }
        type User implements Node { secret(tier: String = "gold"): String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: { user: () => ({ __typename: 'User', id: 'a' }) },
        User: { secret: (_parent: unknown, args: { tier?: string }) => `tier:${args.tier}` },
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
              maxFn: (_ctx, args) => ((args as { tier?: string }).tier === 'gold' ? null : 1),
            },
          ],
        }),
      ],
    });
    const run = async () => {
      const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
      return execute({
        schema: s,
        document: parse('{ user { secret } }'),
        contextValue: await contextFactory(),
      });
    };
    expect(await run()).toEqual({ data: { user: { secret: 'tier:gold' } } });
    expect(await run()).toEqual({ data: { user: { secret: 'tier:gold' } } });
  });

  it('a Node fragment still stops an exhausted nested quota before the parent resolver', async () => {
    using cache = new InMemoryLRUCache();
    const user = jest.fn(() => ({ __typename: 'User', id: 'a' }));
    const secret = jest.fn(() => 'secret-a');
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node {
          id: ID!
          secret: String
        }
        type Query { user: Node! }
        type User implements Node { id: ID!, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: { user },
        User: { secret },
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
              message: 'limited',
            },
          ],
        }),
      ],
    });
    const run = async () => {
      const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
      return execute({
        schema: s,
        document: parse('{ user { ... on Node { secret } } }'),
        contextValue: await contextFactory(),
      });
    };
    expect(await run()).toEqual({ data: { user: { secret: 'secret-a' } } });
    expect(user).toHaveBeenCalledTimes(1);
    const limited = await run();
    expect(limited.errors?.[0]?.message).toBe('limited');
    expect(user).toHaveBeenCalledTimes(1);
    expect(secret).toHaveBeenCalledTimes(1);
  });

  it('stops parent work when an interface quota already has the supplied arguments', async () => {
    using cache = new InMemoryLRUCache();
    let parentCalls = 0;
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret(tier: String): String }
        type Query { user: Node }
        type User implements Node { secret(tier: String): String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          user: () => {
            parentCalls += 1;
            return { __typename: 'User' };
          },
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
              max: 1,
              ttl: 60_000,
              identifier: '{$args.tier}',
              message: 'node denied',
            },
          ],
        }),
      ],
    });
    const run = async () => {
      const { schema: s, execute, contextFactory } = getEnveloped({});
      return execute({
        schema: s,
        document: parse('{ user { secret(tier: "gold") } }'),
        contextValue: await contextFactory(),
      });
    };
    expect(await run()).toEqual({ data: { user: { secret: 'secret-a' } } });
    const limited = await run();
    expect(limited.errors?.[0]?.message).toBe('node denied');
    expect(parentCalls).toBe(1);
  });
});
