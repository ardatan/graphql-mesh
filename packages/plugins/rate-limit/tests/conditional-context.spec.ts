/* eslint-disable import/no-extraneous-dependencies */
import { defaultFieldResolver, parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { effectiveBucket, rateLimitCacheKey } from './conditional-helpers.js';
import { directiveSDL, graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (request context)', () => {
  it('nested context-only rule charges once even when a later rule uses $this', async () => {
    using cache = new InMemoryLRUCache();
    const secret = jest.fn((parent: { id: string }) => `secret-${parent.id}`);
    const schema = makeExecutableSchema({
      typeDefs: `
        ${directiveSDL}
        type Query { users: [User!]! }
        type User {
          id: ID!
          secret: String
            @rateLimit(max: 1, window: "1m", identifier: "{$context.userId}", message: "context limited")
            @rateLimit(max: 1, window: "1m", when: "$this.isVip", identifier: "{$this.id}")
        }
      `,
      resolvers: {
        Query: {
          users: () => [
            { id: 'a', isVip: false },
            { id: 'b', isVip: false },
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
    expect(limited.errors?.[0]?.message).toBe('context limited');
    expect(secret).toHaveBeenCalledTimes(2);
  });

  it('isolates bucket history across different windows for the same identity', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: 'type Query { foo: String bar: String }',
      resolvers: { Query: { foo: () => 'foo', bar: () => 'bar' } },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          cache,
          config: [
            {
              type: 'Query',
              field: 'foo',
              max: 1,
              ttl: 60_000,
              identifier: 'shared',
              when: '$context.short',
            },
            {
              type: 'Query',
              field: 'foo',
              max: 1,
              ttl: 1_000,
              identifier: 'shared',
            },
          ],
        }),
      ],
    });
    const run = async (context: Record<string, unknown>) => {
      const { schema: s, execute, contextFactory } = getEnveloped(context);
      return execute({
        schema: s,
        document: parse('{ foo }'),
        contextValue: await contextFactory(),
      });
    };

    expect(await run({ short: true })).toEqual({ data: { foo: 'foo' } });
    expect((await run({ short: true })).errors?.[0]?.message).toMatch(/exceeded/);
    // Different window on the same field and identity still has its own admit slot.
    expect(await run({ short: false })).toEqual({ data: { foo: 'foo' } });
    expect((await run({ short: false })).errors?.[0]?.message).toMatch(/exceeded/);
  });

  it('overlapping executes that reuse one context keep separate admissions', async () => {
    using cache = new InMemoryLRUCache();
    let releaseUsers!: () => void;
    const usersGate = new Promise<void>(resolve => {
      releaseUsers = resolve;
    });
    let enteredUsers = 0;
    let releaseEnteredUsers!: () => void;
    const bothUsersEntered = new Promise<void>(resolve => {
      releaseEnteredUsers = resolve;
    });
    const secret = jest.fn(() => 'secret');
    const schema = makeExecutableSchema({
      typeDefs: `
        ${directiveSDL}
        interface Node {
          id: ID!
          secret: String
            @rateLimit(max: 1, window: "1m", identifier: "{$context.userId}", message: "limited")
        }
        type Query { users: [Node!]! }
        type User implements Node {
          id: ID!
          secret: String
        }
        type Bot implements Node {
          id: ID!
          secret: String
        }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          users: async () => {
            enteredUsers += 1;
            if (enteredUsers === 2) {
              releaseEnteredUsers();
            }
            await bothUsersEntered;
            await usersGate;
            return [{ __typename: 'User', id: 'a' }];
          },
        },
        User: { secret },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const shared = { userId: 'u1' };
    const { schema: s, execute } = getEnveloped(shared);
    const run = () =>
      execute({
        schema: s,
        document: parse('{ users { ... on User { secret } } }'),
        contextValue: shared,
      });

    const first = run();
    const second = run();
    await bothUsersEntered;
    releaseUsers();
    const results = await Promise.all([first, second]);
    const ok = results.filter(result => result.errors == null);
    const limited = results.filter(result =>
      result.errors?.some(error => error.message === 'limited'),
    );
    expect(ok).toHaveLength(1);
    expect(limited).toHaveLength(1);
    expect(secret).toHaveBeenCalledTimes(1);
  });

  it('overlapping executes that share one context do not share rate-limit state', async () => {
    using cache = new InMemoryLRUCache();
    const seen: unknown[] = [];
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { node: Node! }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: { node: () => ({ __typename: 'User' }) },
        User: {
          secret: (_parent, _args, context: { userId: string }) => {
            seen.push(context.userId);
            return context.userId;
          },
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
              type: 'Node',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: '{$context.userId}',
              message: 'node denied',
            },
          ],
        }),
      ],
    });
    const shared = { userId: 'shared-user' };
    const { schema: s, execute } = getEnveloped(shared);
    const run = () =>
      execute({
        schema: s,
        document: parse('{ node { secret } }'),
        contextValue: shared,
      });
    const results = await Promise.all([run(), run()]);
    expect(seen).toEqual(['shared-user']);
    expect(results.filter(result => result.data?.node?.secret === 'shared-user')).toHaveLength(1);
    expect(results.filter(result => result.errors?.[0]?.message === 'node denied')).toHaveLength(1);
  });

  it('aliased interface fields charge distinct context-only locations', async () => {
    using cache = new InMemoryLRUCache();
    const secret = jest.fn(() => 'secret');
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
        Query: {
          user: () => ({ __typename: 'User', id: 'a' }),
        },
        User: { secret },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const result = await execute({
      schema: s,
      document: parse('{ user { first: secret second: secret } }'),
      contextValue: await contextFactory(),
    });
    expect(result.errors?.map(error => error.message)).toEqual(['limited']);
    expect(result.errors?.[0]?.path).toEqual(['user', 'second']);
    // Exhausted static interface quota stops the operation before parent work.
    expect(result.data).toBeUndefined();
    expect(secret).toHaveBeenCalledTimes(0);
  });

  it('keeps context-only share when a later plugin replaces the executor', async () => {
    using cache = new InMemoryLRUCache();
    const secret = jest.fn(() => 'secret');
    const schema = makeExecutableSchema({
      typeDefs: `
        ${directiveSDL}
        type Query { user: User! }
        type User {
          id: ID!
          secret: String
            @rateLimit(max: 1, window: "1m", identifier: "{$context.userId}", message: "limited")
        }
      `,
      resolvers: {
        Query: { user: () => ({ id: 'a' }) },
        User: { secret },
      },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({ cache, config: [] }),
        // Mimic useJIT: replace execute without composing any prior wrapper.
        {
          onExecute({ setExecuteFn }) {
            setExecuteFn(args => normalizedExecutor(args));
          },
        },
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const result = await execute({
      schema: s,
      document: parse('{ user { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({ data: { user: { secret: 'secret' } } });
    expect(secret).toHaveBeenCalledTimes(1);
  });

  it('does not reuse a context-only admission across different maxima', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node {
          id: ID!
          secret(tier: String!): String
        }
        type Query { nodes: [Node!]! node(tier: String!): Node! }
        type User implements Node {
          id: ID!
          secret(tier: String!): String
        }
        type Admin implements Node {
          id: ID!
          secret(tier: String!): String
        }
      `,
      resolvers: {
        Node: {
          __resolveType: (parent: { __typename?: string }) => parent.__typename ?? 'User',
        },
        Query: {
          nodes: () => [
            { __typename: 'User', id: 'u' },
            { __typename: 'Admin', id: 'a' },
          ],
          node: () => ({ __typename: 'Admin', id: 'a' }),
        },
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
              type: 'Node',
              field: 'secret',
              max: 10,
              ttl: 60_000,
              identifier: '{context.userId}',
              maxFn: (_ctx, args) => ((args as { tier?: string }).tier === 'gold' ? 10 : 1),
            },
          ],
        }),
      ],
    });
    const run = async (document: string) => {
      const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
      return execute({
        schema: s,
        document: parse(document),
        contextValue: await contextFactory(),
      });
    };
    const mixed = await run(
      '{ nodes { ... on User { secret(tier: "gold") } ... on Admin { secret(tier: "free") } } }',
    );
    expect(mixed.data).toEqual({
      nodes: [{ secret: 'user-secret' }, { secret: null }],
    });
    expect(mixed.errors?.[0]?.message).toMatch(/exceeded/);
    const laterFree = await run('{ node(tier: "free") { secret(tier: "free") } }');
    expect(laterFree.errors?.[0]?.message).toMatch(/exceeded/);
  });

  it('dotted arrayLengthField costs do not share a looser list admission', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        input Box { ids: [ID!] }
        interface Node { secret(input: Box): String }
        type Query { nodes: [Node!]! }
        type A implements Node { secret(input: Box): String }
        type B implements Node { secret(input: Box): String }
      `,
      resolvers: {
        Node: { __resolveType: (parent: { __typename: string }) => parent.__typename },
        Query: { nodes: () => [{ __typename: 'A' }, { __typename: 'B' }] },
        A: { secret: () => 'a' },
        B: { secret: () => 'b' },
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
              max: 2,
              ttl: 60_000,
              identifier: 'shared',
              arrayLengthField: 'input.ids',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse(`{
        nodes {
          ... on A { secret(input: { ids: ["1"] }) }
          ... on B { secret(input: { ids: ["1", "2", "3"] }) }
        }
      }`),
      contextValue: await contextFactory(),
    });
    expect(result.data).toEqual({ nodes: [{ secret: 'a' }, { secret: null }] });
    expect(result.errors?.[0]?.message).toMatch(/exceeded/);
  });

  it('overlapping executes that reuse one args object keep the first admission', async () => {
    using cache = new InMemoryLRUCache();
    let releaseUser!: () => void;
    const userGate = new Promise<void>(resolve => {
      releaseUser = resolve;
    });
    let releaseEntered!: () => void;
    const firstEntered = new Promise<void>(resolve => {
      releaseEntered = resolve;
    });
    const secret = jest.fn(() => 'secret-a');
    const schema = makeExecutableSchema({
      typeDefs: `
        type Query { user: User! }
        type User { secret: String }
      `,
      resolvers: {
        Query: {
          user: async () => {
            releaseEntered();
            await userGate;
            return { secret: 'pending' };
          },
        },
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
              type: 'User',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'user limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const args = {
      schema: s,
      document: parse('{ user { secret } }'),
      contextValue: await contextFactory(),
    };
    const first = execute(args);
    await firstEntered;
    const second = execute(args);
    const secondResult = await second;
    releaseUser();
    const firstResult = await first;
    expect(secondResult.errors?.[0]?.message).toBe('user limited');
    expect(firstResult).toEqual({ data: { user: { secret: 'secret-a' } } });
    expect(secret).toHaveBeenCalledTimes(1);
  });

  it('unconfigured composite fields keep the execution fieldResolver', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        type Query { user: User }
        type User { profile: Profile }
        type Profile { label: String }
      `,
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          cache,
          config: [{ type: 'Profile', field: 'label', max: 5, ttl: 60_000 }],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse('{ user { profile { label } } }'),
      contextValue: await contextFactory(),
      fieldResolver(source, args, context, info) {
        if (info.fieldName === 'user') {
          return {};
        }
        if (info.fieldName === 'profile') {
          return { label: 'fallback' };
        }
        if (info.fieldName === 'label') {
          return 'fallback';
        }
        return defaultFieldResolver(source, args, context, info);
      },
    });
    expect(result).toEqual({ data: { user: { profile: { label: 'fallback' } } } });
  });

  it('overlapping preflight on one args object keeps the first admission', async () => {
    using cache = new InMemoryLRUCache();
    let releaseGet!: () => void;
    const gate = new Promise<void>(resolve => {
      releaseGet = resolve;
    });
    let entered = 0;
    let resolveEntered!: () => void;
    const enteredGate = new Promise<void>(resolve => {
      resolveEntered = resolve;
    });
    const delayed = {
      get: async (key: string) => {
        entered += 1;
        if (entered === 1) {
          resolveEntered();
          await gate;
        }
        return cache.get(key);
      },
      set: cache.set.bind(cache),
      delete: cache.delete.bind(cache),
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
    };
    const schema = makeExecutableSchema({
      typeDefs: 'type Query { foo: String }',
      resolvers: { Query: { foo: () => 'bar' } },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          cache: delayed as InMemoryLRUCache,
          config: [
            {
              type: 'Query',
              field: 'foo',
              max: 1,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'foo limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const args = {
      schema: s,
      document: parse('{ foo }'),
      contextValue: await contextFactory(),
    };
    const first = execute(args);
    await enteredGate;
    const second = execute(args);
    releaseGet();
    const [firstResult, secondResult] = await Promise.all([first, second]);
    const outcomes = [firstResult, secondResult];
    expect(outcomes.filter(result => result.data?.foo === 'bar')).toHaveLength(1);
    expect(outcomes.filter(result => result.errors?.[0]?.message === 'foo limited')).toHaveLength(
      1,
    );
  });

  it('reads private context fields through the execution state binding', async () => {
    using cache = new InMemoryLRUCache();
    class Context {
      #id = 'u1';

      get userId() {
        return this.#id;
      }

      read() {
        return this.#id;
      }
    }
    const schema = makeExecutableSchema({
      typeDefs: 'type Query { who: String }',
      resolvers: {
        Query: {
          who: (_parent, _args, context: Context) => `${context.userId}:${context.read()}`,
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
              type: 'Query',
              field: 'who',
              max: 1,
              ttl: 60_000,
              identifier: '{$context.userId}',
              message: 'who denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute } = getEnveloped(new Context());
    const result = await execute({
      schema: s,
      document: parse('{ who }'),
      contextValue: new Context(),
    });
    expect(result).toEqual({ data: { who: 'u1:u1' } });
  });

  it('charges each limiter instance for the same nested field', async () => {
    using firstCache = new InMemoryLRUCache();
    using secondCache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { node: Node }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: { node: () => ({ __typename: 'User' }) },
        User: { secret: () => 'secret-a' },
      },
    });
    const config = [
      {
        type: 'Node',
        field: 'secret',
        max: 1,
        ttl: 60_000,
        identifier: 'shared-node',
        message: 'node denied',
      },
    ];
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({ cache: firstCache, config }),
        useMeshRateLimit({ cache: secondCache, config }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const document = parse('{ node { ... on User { secret } } }');
    expect(await execute({ schema: s, document, contextValue: await contextFactory() })).toEqual({
      data: { node: { secret: 'secret-a' } },
    });
    const firstKey = await rateLimitCacheKey('shared-node', 'Node.secret');
    expect(await effectiveBucket(firstCache, firstKey)).toHaveLength(1);
    expect(await effectiveBucket(secondCache, firstKey)).toHaveLength(1);
  });
});
