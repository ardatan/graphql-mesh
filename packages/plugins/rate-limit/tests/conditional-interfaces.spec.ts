/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { effectiveBucket, rateLimitCacheKey } from './conditional-helpers.js';
import { directiveSDL, graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (interface quotas)', () => {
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
