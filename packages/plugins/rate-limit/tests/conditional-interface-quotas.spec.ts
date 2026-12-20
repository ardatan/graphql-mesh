/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { directiveSDL, graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (interface quota inheritance)', () => {
  it('concrete rules shadow interface rules (no double charge)', async () => {
    using cache = new InMemoryLRUCache();
    const secret = jest.fn((parent: { id: string }) => `secret-${parent.id}`);
    const schema = makeExecutableSchema({
      typeDefs: `
        ${directiveSDL}
        interface Node {
          id: ID!
          secret: String
            @rateLimit(max: 1, window: "1m", identifier: "{$this.id}", message: "iface {$this.id}")
        }
        type Query { users: [User!]! }
        type User implements Node {
          id: ID!
          secret: String
            @rateLimit(max: 1, window: "1m", identifier: "{$context.userId}", message: "concrete limited")
        }
      `,
      resolvers: {
        Query: { users: () => [{ id: 'a' }, { id: 'b' }] },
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
        document: parse('{ users { secret } }'),
        contextValue: await contextFactory(),
      });
    };
    expect(await run()).toEqual({
      data: { users: [{ secret: 'secret-a' }, { secret: 'secret-b' }] },
    });
    expect(secret).toHaveBeenCalledTimes(2);
    const limited = await run();
    expect(limited.errors?.map(e => e.message)).toEqual(['concrete limited']);
    expect(secret).toHaveBeenCalledTimes(2);
  });

  it('interface-typed lists defer preflight and enforce concrete rules once', async () => {
    using cache = new InMemoryLRUCache();
    const secret = jest.fn((parent: { id: string }) => `secret-${parent.id}`);
    const schema = makeExecutableSchema({
      typeDefs: `
        ${directiveSDL}
        interface Node {
          id: ID!
          secret: String
            @rateLimit(max: 10, window: "1m", identifier: "{$this.id}", message: "iface {$this.id}")
        }
        type Query { users: [Node!]! }
        type User implements Node {
          id: ID!
          secret: String
            @rateLimit(max: 1, window: "1m", identifier: "{$context.userId}", message: "concrete limited")
        }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          users: () => [
            { __typename: 'User', id: 'a' },
            { __typename: 'User', id: 'b' },
          ],
        },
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
        document: parse('{ users { secret } }'),
        contextValue: await contextFactory(),
      });
    };
    expect(await run()).toEqual({
      data: { users: [{ secret: 'secret-a' }, { secret: 'secret-b' }] },
    });
    expect(secret).toHaveBeenCalledTimes(2);
    const limited = await run();
    expect(limited.errors?.map(e => e.message).sort()).toEqual([
      'concrete limited',
      'concrete limited',
    ]);
    expect(limited.data).toEqual({ users: [{ secret: null }, { secret: null }] });
    expect(secret).toHaveBeenCalledTimes(2);

    // Same context object on a later execute must not reuse admit/deny state.
    const reused = { userId: 'u1' };
    const { schema: s, execute } = getEnveloped(reused);
    const again = () =>
      execute({
        schema: s,
        document: parse('{ users { secret } }'),
        contextValue: reused,
      });
    expect(await again()).toMatchObject({
      errors: expect.arrayContaining([expect.objectContaining({ message: 'concrete limited' })]),
    });
    expect(await again()).toMatchObject({
      errors: expect.arrayContaining([expect.objectContaining({ message: 'concrete limited' })]),
    });
  });

  it('inherited interface quotas share one bucket across implementing types', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        ${directiveSDL}
        interface Node {
          id: ID!
          secret: String
            @rateLimit(max: 1, window: "1m", identifier: "{$context.userId}", message: "limited")
        }
        type Query {
          user: Node!
          admin: Node!
        }
        type User implements Node {
          id: ID!
          secret: String
        }
        type Admin implements Node {
          id: ID!
          secret: String
        }
      `,
      resolvers: {
        Node: {
          __resolveType: (parent: { __typename?: string }) => parent.__typename ?? 'User',
        },
        Query: {
          user: () => ({ __typename: 'User', id: 'u' }),
          admin: () => ({ __typename: 'Admin', id: 'a' }),
        },
        User: { secret: () => 'user-secret' },
        Admin: { secret: () => 'admin-secret' },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const run = async (document: string) => {
      const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
      return execute({
        schema: s,
        document: parse(document),
        contextValue: await contextFactory(),
      });
    };

    expect(await run('{ user { secret } }')).toEqual({
      data: { user: { secret: 'user-secret' } },
    });
    // Same identity under Admin must share the Node.secret quota.
    const limited = await run('{ admin { secret } }');
    expect(limited.errors?.map(error => error.message)).toEqual(['limited']);
    expect(limited.data).toBeUndefined();
  });

  it('interface selection still consumes the interface quota when the concrete rule is looser', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        ${directiveSDL}
        interface Node {
          id: ID!
          secret: String
            @rateLimit(max: 1, window: "1m", identifier: "{$context.userId}", message: "iface limited")
        }
        type Query { user: Node! }
        type User implements Node {
          id: ID!
          secret: String
            @rateLimit(max: 5, window: "1m", identifier: "{$context.userId}", message: "concrete limited")
        }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: { user: () => ({ __typename: 'User', id: 'a' }) },
        User: { secret: () => 'secret-a' },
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
    const limited = await run();
    expect(limited.errors?.[0]?.message).toBe('iface limited');
    expect(limited.data).toBeUndefined();

    // Type-conditioned selections still resolve as User, but they remain
    // interface selections and must not skip the interface ceiling.
    const typed = async () => {
      const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u2' });
      return execute({
        schema: s,
        document: parse('{ user { ... on User { secret } } }'),
        contextValue: await contextFactory(),
      });
    };
    expect(await typed()).toEqual({ data: { user: { secret: 'secret-a' } } });
    const typedLimited = await typed();
    expect(typedLimited.errors?.[0]?.message).toBe('iface limited');
    expect(typedLimited.data).toEqual({ user: { secret: null } });
  });
});
