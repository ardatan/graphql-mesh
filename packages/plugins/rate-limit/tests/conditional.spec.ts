/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { isRateLimitPredicateTrue, normalizeRateLimitPredicateTemplate } from '../src/rules.js';
import { directiveSDL, graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (per-role / conditional)', () => {
  describe('isRateLimitPredicateTrue', () => {
    it.each([
      [true, true],
      [false, false],
      [1, false],
      [0, false],
      ['admin', false],
      ['true', false],
      [null, false],
      [undefined, false],
    ])('%j → %s', (value, expected) => {
      expect(isRateLimitPredicateTrue(value)).toBe(expected);
    });
  });

  describe('normalizeRateLimitPredicateTemplate', () => {
    it('wraps unbraced $paths and leaves braced templates alone', () => {
      expect(normalizeRateLimitPredicateTemplate('$context.isAdmin')).toBe('{$context.isAdmin}');
      expect(normalizeRateLimitPredicateTemplate('{$context.isAdmin}')).toBe('{$context.isAdmin}');
      expect(normalizeRateLimitPredicateTemplate('context.isAdmin')).toBe('{context.isAdmin}');
    });
  });

  it('skipIfFn bypasses limiting for admins while still limiting others', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: 'type Query { foo: String }',
      resolvers: { Query: { foo: () => 'bar' } },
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
              identifier: '{context.userId}',
              skipIfFn: ctx => (ctx as { role?: string }).role === 'admin',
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

    expect(await run({ userId: 'u1', role: 'user' })).toEqual({ data: { foo: 'bar' } });
    expect((await run({ userId: 'u1', role: 'user' })).errors?.[0]?.message).toBe(
      'Rate limit of "Query.foo" exceeded',
    );

    for (let i = 0; i < 5; i++) {
      expect(await run({ userId: 'admin-1', role: 'admin' })).toEqual({ data: { foo: 'bar' } });
    }
  });

  it.each(['$context.isAdmin', '{$context.isAdmin}'])(
    'skipIf %j bypasses when the value is boolean true',
    async skipIf => {
      using cache = new InMemoryLRUCache();
      const schema = makeExecutableSchema({
        typeDefs: `
        ${directiveSDL}
        type Query {
          foo: String @rateLimit(max: 1, window: "1m", skipIf: ${JSON.stringify(skipIf)})
        }
      `,
        resolvers: { Query: { foo: () => 'bar' } },
      });
      const getEnveloped = envelop({
        plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
      });
      const run = async (context: Record<string, unknown>) => {
        const { schema: s, execute, contextFactory } = getEnveloped(context);
        return execute({
          schema: s,
          document: parse('{ foo }'),
          contextValue: await contextFactory(),
        });
      };

      expect(await run({ isAdmin: false })).toEqual({ data: { foo: 'bar' } });
      expect((await run({ isAdmin: false })).errors?.[0]?.message).toMatch(/exceeded/);
      expect(await run({ isAdmin: true })).toEqual({ data: { foo: 'bar' } });
      expect(await run({ isAdmin: true })).toEqual({ data: { foo: 'bar' } });
    },
  );

  it('first-match whenFn selects different max per role', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: 'type Query { foo: String }',
      resolvers: { Query: { foo: () => 'bar' } },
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
              max: 3,
              ttl: 60_000,
              identifier: '{context.userId}',
              whenFn: ctx => (ctx as { role?: string }).role === 'premium',
            },
            {
              type: 'Query',
              field: 'foo',
              max: 1,
              ttl: 60_000,
              identifier: '{context.userId}',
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

    expect(await run({ userId: 'p1', role: 'premium' })).toEqual({ data: { foo: 'bar' } });
    expect(await run({ userId: 'p1', role: 'premium' })).toEqual({ data: { foo: 'bar' } });
    expect(await run({ userId: 'p1', role: 'premium' })).toEqual({ data: { foo: 'bar' } });
    expect((await run({ userId: 'p1', role: 'premium' })).errors?.[0]?.message).toMatch(/exceeded/);

    expect(await run({ userId: 'u1', role: 'user' })).toEqual({ data: { foo: 'bar' } });
    expect((await run({ userId: 'u1', role: 'user' })).errors?.[0]?.message).toMatch(/exceeded/);
  });

  it('maxFn returning null skips limiting for that request', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: 'type Query { foo: String }',
      resolvers: { Query: { foo: () => 'bar' } },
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
              identifier: '{context.userId}',
              maxFn: ctx => ((ctx as { role?: string }).role === 'admin' ? null : 1),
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

    expect(await run({ userId: 'a1', role: 'admin' })).toEqual({ data: { foo: 'bar' } });
    expect(await run({ userId: 'a1', role: 'admin' })).toEqual({ data: { foo: 'bar' } });
    expect(await run({ userId: 'u1', role: 'user' })).toEqual({ data: { foo: 'bar' } });
    expect((await run({ userId: 'u1', role: 'user' })).errors?.[0]?.message).toMatch(/exceeded/);
  });

  it('repeatable @rateLimit directives use first matching when', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        ${directiveSDL}
        type Query {
          foo: String
            @rateLimit(max: 3, window: "1m", when: "$context.isPremium", identifier: "{$context.userId}")
            @rateLimit(max: 1, window: "1m", identifier: "{$context.userId}")
        }
      `,
      resolvers: { Query: { foo: () => 'bar' } },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const run = async (context: Record<string, unknown>) => {
      const { schema: s, execute, contextFactory } = getEnveloped(context);
      return execute({
        schema: s,
        document: parse('{ foo }'),
        contextValue: await contextFactory(),
      });
    };

    expect(await run({ userId: 'p1', isPremium: true })).toEqual({ data: { foo: 'bar' } });
    expect(await run({ userId: 'p1', isPremium: true })).toEqual({ data: { foo: 'bar' } });
    expect(await run({ userId: 'p1', isPremium: true })).toEqual({ data: { foo: 'bar' } });
    expect((await run({ userId: 'p1', isPremium: true })).errors?.[0]?.message).toMatch(/exceeded/);

    expect(await run({ userId: 'u1', isPremium: false })).toEqual({ data: { foo: 'bar' } });
    expect((await run({ userId: 'u1', isPremium: false })).errors?.[0]?.message).toMatch(
      /exceeded/,
    );
  });

  it('rejects multiple unconditional rules for the same field', () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: 'type Query { foo: String }',
      resolvers: { Query: { foo: () => 'bar' } },
    });
    expect(() =>
      envelop({
        plugins: [
          graphQLEnginePlugin,
          useSchema(schema),
          useMeshRateLimit({
            cache,
            config: [
              { type: 'Query', field: 'foo', max: 1, ttl: 60_000, identifier: 'a' },
              { type: 'Query', field: 'foo', max: 2, ttl: 60_000, identifier: 'b' },
            ],
          }),
        ],
      }),
    ).toThrow(/multiple unconditional rate-limit rules/);
  });

  it('omitted directive max defaults to 5', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        ${directiveSDL}
        type Query {
          foo: String @rateLimit(window: "1m", identifier: "{$context.userId}")
        }
      `,
      resolvers: { Query: { foo: () => 'bar' } },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const run = async () => {
      const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
      return execute({
        schema: s,
        document: parse('{ foo }'),
        contextValue: await contextFactory(),
      });
    };
    for (let i = 0; i < 5; i++) {
      expect(await run()).toEqual({ data: { foo: 'bar' } });
    }
    expect((await run()).errors?.[0]?.message).toMatch(/exceeded/);
  });

  it('whenFn wins over a parent-dependent when template for nested preflight', async () => {
    using cache = new InMemoryLRUCache();
    const secret = jest.fn((parent: { id: string }) => `secret-${parent.id}`);
    const schema = makeExecutableSchema({
      typeDefs: `
        type Query { users: [User!]! }
        type User { id: ID! secret: String }
      `,
      resolvers: {
        Query: { users: () => [{ id: 'a' }, { id: 'b' }] },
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
              when: '$this.isVip',
              whenFn: () => true,
              message: 'context limited',
            },
          ],
        }),
      ],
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
            @rateLimit(max: 1, window: "1m", identifier: "{$this.id}", message: "iface {$this.id}")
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

  it('maxFn returning 0 denies every call', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: 'type Query { foo: String }',
      resolvers: { Query: { foo: () => 'bar' } },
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
              max: 5,
              ttl: 60_000,
              identifier: '{context.userId}',
              maxFn: () => 0,
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const result = await execute({
      schema: s,
      document: parse('{ foo }'),
      contextValue: await contextFactory(),
    });
    expect(result.errors?.[0]?.message).toMatch(/exceeded/);
    expect(result.data).toBeUndefined();
  });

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
            },
            {
              type: 'Query',
              field: 'bar',
              max: 1,
              ttl: 1_000,
              identifier: 'shared',
            },
          ],
        }),
      ],
    });
    const run = async (query: string) => {
      const { schema: s, execute, contextFactory } = getEnveloped({});
      return execute({
        schema: s,
        document: parse(query),
        contextValue: await contextFactory(),
      });
    };

    expect(await run('{ foo }')).toEqual({ data: { foo: 'foo' } });
    expect((await run('{ foo }')).errors?.[0]?.message).toMatch(/exceeded/);
    // Different window → separate history; bar still has its own admit slot.
    expect(await run('{ bar }')).toEqual({ data: { bar: 'bar' } });
    expect((await run('{ bar }')).errors?.[0]?.message).toMatch(/exceeded/);
  });

  it('overlapping executes that reuse one context keep separate admissions', async () => {
    using cache = new InMemoryLRUCache();
    let releaseUsers!: () => void;
    const usersGate = new Promise<void>(resolve => {
      releaseUsers = resolve;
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
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          users: async () => {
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
        document: parse('{ users { secret } }'),
        contextValue: shared,
      });

    const first = run();
    // Let A park inside the root resolver before B starts.
    await new Promise(resolve => setImmediate(resolve));
    const second = run();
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
    expect(result.data).toEqual({ user: { first: 'secret', second: null } });
    expect(secret).toHaveBeenCalledTimes(1);
  });

  it('when no when-clause matches, the field is unlimited', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: 'type Query { foo: String }',
      resolvers: { Query: { foo: () => 'bar' } },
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
              identifier: '{context.userId}',
              whenFn: ctx => (ctx as { role?: string }).role === 'limited',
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

    for (let i = 0; i < 5; i++) {
      expect(await run({ userId: 'u1', role: 'guest' })).toEqual({ data: { foo: 'bar' } });
    }
    expect(await run({ userId: 'u2', role: 'limited' })).toEqual({ data: { foo: 'bar' } });
    expect((await run({ userId: 'u2', role: 'limited' })).errors?.[0]?.message).toMatch(/exceeded/);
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
    expect(limited.data).toEqual({ admin: { secret: null } });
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
});
