/* eslint-disable import/no-extraneous-dependencies */
import { defaultFieldResolver, parse, validate } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { hashSHA256 } from '@graphql-mesh/hash-sha256';
import { normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { isRateLimitPredicateTrue, normalizeRateLimitPredicateTemplate } from '../src/rules.js';
import { directiveSDL, graphQLEnginePlugin } from './helpers.js';

async function rateLimitCacheKey(identifier: string, fieldName: string, windowMs = 60_000) {
  const hash = await hashSHA256(JSON.stringify([identifier, fieldName, windowMs]));
  return `rate-limit:sha256:{${hash}}`;
}

function bucketStamp(entry: number | { t: number; id?: string }): number {
  return typeof entry === 'number' ? entry : entry.t;
}

function bucketId(entry: number | { t: number; id?: string }): string | undefined {
  return typeof entry === 'number' ? undefined : entry.id;
}

async function effectiveBucket(cache: InMemoryLRUCache, key: string) {
  const stamps =
    ((await cache.get(key)) as Array<number | { t: number; id?: string }> | undefined) ?? [];
  const refunds =
    ((await cache.get(`${key}:refunds`)) as
      Array<number | { t: number; id?: string }> | undefined) ?? [];
  const remaining = [...refunds];
  return stamps
    .filter(stamp => {
      const id = bucketId(stamp);
      const index = remaining.findIndex(refund => {
        const refundId = bucketId(refund);
        if (id && refundId) {
          return id === refundId;
        }
        return bucketStamp(refund) === bucketStamp(stamp);
      });
      if (index === -1) {
        return true;
      }
      remaining.splice(index, 1);
      return false;
    })
    .map(bucketStamp);
}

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
    expect(limited.data).toBeUndefined();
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

  it('later exclusive interface fragments do not hide the executed interface quota', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        interface Other { secret: String }
        union Root = A | B
        type Query { root: Root! }
        type A { item: Node }
        type B { item: Other }
        type User implements Node & Other { secret: String }
      `,
      resolvers: {
        Root: { __resolveType: () => 'A' },
        Node: { __resolveType: () => 'User' },
        Other: { __resolveType: () => 'User' },
        Query: { root: () => ({ __typename: 'A', item: { __typename: 'User' } }) },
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
              identifier: '{context.userId}',
              message: 'node limited',
            },
            {
              type: 'Other',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'other limited',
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
        document: parse('{ root { ... on A { item { secret } } ... on B { item { secret } } } }'),
        contextValue: await contextFactory(),
      });
    };
    expect(await run()).toEqual({ data: { root: { item: { secret: 'secret-a' } } } });
    const limited = await run();
    expect(limited.errors?.[0]?.message).toBe('node limited');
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

  it.each(['$args.unlimited', '{$args.unlimited}'])(
    'unbraced and braced argument predicates %j defer abstract preflight',
    async skipIf => {
      using cache = new InMemoryLRUCache();
      const schema = makeExecutableSchema({
        typeDefs: `
          interface Node { secret(unlimited: Boolean = false): String }
          type Query { user: Node! }
          type User implements Node { secret(unlimited: Boolean = true): String }
        `,
        resolvers: {
          Node: { __resolveType: () => 'User' },
          Query: { user: () => ({ __typename: 'User' }) },
          User: {
            secret: (_parent: unknown, args: { unlimited?: boolean }) =>
              `unlimited:${args.unlimited}`,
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
                max: 0,
                ttl: 60_000,
                identifier: '{context.userId}',
                skipIf,
                message: 'node denied',
              },
            ],
          }),
        ],
      });
      const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
      const result = await execute({
        schema: s,
        document: parse('{ user { secret } }'),
        contextValue: await contextFactory(),
      });
      expect(result).toEqual({ data: { user: { secret: 'unlimited:true' } } });
    },
  );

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

  it('composite fields under an active Named fragment still consume that quota', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { id: ID! }
        interface Named { profile: Profile }
        type Profile { label: String }
        type Query { user: Node! }
        type User implements Node & Named { id: ID!, profile: Profile }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Named: { __resolveType: () => 'User' },
        Query: { user: () => ({ __typename: 'User', id: 'a' }) },
        User: { profile: () => ({ label: 'a' }) },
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
              field: 'profile',
              max: 1,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'named limited',
            },
            {
              type: 'User',
              field: 'profile',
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
        document: parse('{ user { ... on Named { profile { label } } } }'),
        contextValue: await contextFactory(),
      });
    };
    expect(await run()).toEqual({ data: { user: { profile: { label: 'a' } } } });
    expect((await run()).errors?.[0]?.message).toBe('named limited');
  });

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

  it('an inactive named fragment occurrence does not apply its interface quota', async () => {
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
      document: parse(`
        query {
          user {
            ... on Cat { ...Secret }
            ...Fields
          }
        }
        fragment Fields on Node { secret }
        fragment Secret on Named { secret }
      `),
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({ data: { user: { secret: 'secret-a' } } });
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

  it('a concrete refusal does not debit a parent-dependent interface ceiling', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { id: ID!, secret: String }
        type Query { a: Node!, b: Node! }
        type A implements Node { id: ID!, secret: String }
        type B implements Node { id: ID!, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: (parent: { __typename: string }) => parent.__typename },
        Query: {
          a: () => ({ __typename: 'A', id: 'same' }),
          b: () => ({ __typename: 'B', id: 'same' }),
        },
        A: { secret: () => 'secret-a' },
        B: { secret: () => 'secret-b' },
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
              identifier: '{$this.id}',
              message: 'node denied',
            },
            {
              type: 'A',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'concrete denied',
            },
            {
              type: 'B',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'b limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const denied = await execute({
      schema: s,
      document: parse('{ a { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(denied.errors?.[0]?.message).toBe('concrete denied');
    const allowed = await execute({
      schema: s,
      document: parse('{ b { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(allowed).toEqual({ data: { b: { secret: 'secret-b' } } });
  });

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

  it('a concrete refusal does not debit a static interface quota', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { a: Node!, b: Node! }
        type A implements Node { secret: String }
        type B implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: (parent: { __typename: string }) => parent.__typename },
        Query: {
          a: () => ({ __typename: 'A' }),
          b: () => ({ __typename: 'B' }),
        },
        A: { secret: () => 'secret-a' },
        B: { secret: () => 'secret-b' },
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
              message: 'node denied',
            },
            {
              type: 'A',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'concrete denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const denied = await execute({
      schema: s,
      document: parse('{ a { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(denied.errors?.[0]?.message).toBe('concrete denied');
    const allowed = await execute({
      schema: s,
      document: parse('{ b { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(allowed).toEqual({ data: { b: { secret: 'secret-b' } } });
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

  it('an iterable list still applies a Named fragment ceiling', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        interface Named { secret: String }
        type Query { nodes: [Node!]! }
        type User implements Node & Named { secret: String }
        type Plain implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: (parent: { __typename: string }) => parent.__typename },
        Named: { __resolveType: () => 'User' },
        Query: {
          nodes: function* () {
            yield { __typename: 'User' };
          },
        },
        User: { secret: () => 'secret' },
        Plain: { secret: () => 'plain' },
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
              message: 'user limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const result = await execute({
      schema: s,
      document: parse('{ nodes { ... on Named { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(result.errors?.[0]?.message).toBe('named denied');
    expect(result.data).toEqual({ nodes: [{ secret: null }] });
  });

  it('a rejected parent-dependent attempt stays in the bucket', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        type Query { user: User! }
        type User { id: ID!, secret: String }
      `,
      resolvers: {
        Query: { user: () => ({ id: 'a' }) },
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
              type: 'User',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'user limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const run = async () =>
      execute({
        schema: s,
        document: parse('{ user { secret } }'),
        contextValue: await contextFactory(),
      });
    expect(await run()).toEqual({ data: { user: { secret: 'secret' } } });
    expect((await run()).errors?.[0]?.message).toBe('user limited');
    const keys = (await cache.getKeysByPrefix('rate-limit:')).filter(
      key => !key.endsWith(':pending-index') && !key.includes(':pending:'),
    );
    const stamps = ((await cache.get(keys[0]!)) as unknown[] | undefined) ?? [];
    expect(stamps.length).toBeGreaterThan(1);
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

  it('a concrete refusal does not refund a shared interface charge another item used', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node!]! }
        type A implements Node { secret: String }
        type B implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: (parent: { __typename: string }) => parent.__typename },
        Query: {
          nodes: () => [{ __typename: 'A' }, { __typename: 'B' }],
        },
        A: { secret: () => 'secret-a' },
        B: { secret: () => 'secret-b' },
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
              message: 'node denied',
            },
            {
              type: 'A',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: '{context.userId}',
              message: 'concrete denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const first = await execute({
      schema: s,
      document: parse('{ nodes { ... on A { secret } ... on B { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(first.data).toEqual({ nodes: [{ secret: null }, { secret: 'secret-b' }] });
    expect(first.errors?.[0]?.message).toBe('concrete denied');
    const later = await execute({
      schema: s,
      document: parse('{ nodes { ... on B { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(later.errors?.[0]?.message).toBe('node denied');
  });

  it('a refunded preview admission is not reused by the next list item', async () => {
    using cache = new InMemoryLRUCache();
    const nodeKey = await rateLimitCacheKey('node-preview', 'Node.secret');
    let nodeReads = 0;
    const wrapped = {
      get: async (key: string) => {
        // The first Node preview sees a full bucket. The consume that follows
        // sees capacity again, so that unexpected admit must be refunded
        // without leaving a reusable admission.
        if (key === nodeKey && nodeReads === 0) {
          nodeReads += 1;
          return [Date.now()];
        }
        if (key === nodeKey) {
          nodeReads += 1;
        }
        return cache.get(key);
      },
      set: cache.set.bind(cache),
      delete: cache.delete.bind(cache),
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
    };
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node!]! }
        type A implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'A' },
        Query: { nodes: () => [{ __typename: 'A' }, { __typename: 'A' }] },
        A: { secret: () => 'secret-a' },
      },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          cache: wrapped as InMemoryLRUCache,
          config: [
            {
              type: 'Node',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: 'node-preview',
              message: 'node denied',
            },
            {
              type: 'A',
              field: 'secret',
              max: 5,
              ttl: 60_000,
              identifier: 'concrete-preview',
              message: 'concrete limited',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({ userId: 'u1' });
    const first = await execute({
      schema: s,
      document: parse('{ nodes { ... on A { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(first.errors?.some(error => error.message === 'node denied')).toBe(true);
    expect(
      first.data?.nodes?.some((item: { secret?: string } | null) => item?.secret === 'secret-a'),
    ).toBe(true);
    const later = await execute({
      schema: s,
      document: parse('{ nodes { ... on A { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(later.errors?.[0]?.message).toBe('node denied');
    expect(nodeReads).toBeGreaterThan(1);
  });

  it('a failed item does not refund a shared ceiling another item is still using', async () => {
    using cache = new InMemoryLRUCache();
    const nodeKeyA = await rateLimitCacheKey('a', 'Node.secret');
    const nodeKeyB = await rateLimitCacheKey('b', 'Node.secret');
    const concreteKey = await rateLimitCacheKey('concrete-bucket', 'A.secret');
    const nodeReads = new Map<string, number>();
    let releaseFirstCommit!: () => void;
    const firstCommitGate = new Promise<void>(resolve => {
      releaseFirstCommit = resolve;
    });
    let releaseSecondCommit!: () => void;
    const secondCommitGate = new Promise<void>(resolve => {
      releaseSecondCommit = resolve;
    });
    let commitGets = 0;
    let firstCommitKey: string | undefined;
    let resolvePreviews!: () => void;
    const previewsReady = new Promise<void>(resolve => {
      resolvePreviews = resolve;
    });
    let resolveConcreteStarted!: () => void;
    const concreteStarted = new Promise<void>(resolve => {
      resolveConcreteStarted = resolve;
    });
    let resolveSiblingSettled!: () => void;
    const siblingSettled = new Promise<void>(resolve => {
      resolveSiblingSettled = resolve;
    });
    let releaseSecret!: () => void;
    const secretGate = new Promise<void>(resolve => {
      releaseSecret = resolve;
    });
    let releaseConcrete!: () => void;
    const concreteGate = new Promise<void>(resolve => {
      releaseConcrete = resolve;
    });
    const wrapped = {
      get: async (key: string) => {
        if (key === nodeKeyA || key === nodeKeyB) {
          const reads = (nodeReads.get(key) ?? 0) + 1;
          nodeReads.set(key, reads);
          if ((nodeReads.get(nodeKeyA) ?? 0) >= 1 && (nodeReads.get(nodeKeyB) ?? 0) >= 1) {
            resolvePreviews();
          }
          // The first read is the preview. Hold commit reads until both items
          // have previewed, then let one commit through and fail the other.
          if (reads > 1) {
            commitGets += 1;
            if (commitGets === 1) {
              firstCommitKey = key;
              await firstCommitGate;
            } else {
              await secondCommitGate;
            }
          }
        }
        return cache.get(key);
      },
      set: async (key: string, value: unknown, options?: { ttl?: number }) => {
        if (key === concreteKey) {
          // The node receipt is already recorded. Hold the successful item
          // here, before its shared use can settle.
          resolveConcreteStarted();
          await concreteGate;
        }
        await cache.set(key, value, options);
        // The failed sibling writes a second Node timestamp after its commit
        // sees the filled bucket. Settlement runs after that write.
        if (
          firstCommitKey &&
          key !== firstCommitKey &&
          (key === nodeKeyA || key === nodeKeyB) &&
          Array.isArray(value) &&
          value.length >= 2
        ) {
          resolveSiblingSettled();
        }
      },
      delete: cache.delete.bind(cache),
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
    };
    let nodes = [
      { __typename: 'A', id: 'a' },
      { __typename: 'A', id: 'b' },
    ];
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { id: ID!, secret: String }
        type Query { nodes: [Node!]! }
        type A implements Node { id: ID!, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'A' },
        Query: {
          nodes: () => nodes,
        },
        A: {
          secret: async (parent: { id: string }) => {
            // Hold the successful item after its ceilings have committed and
            // the shared receipt is recorded.
            await secretGate;
            return `secret-${parent.id}`;
          },
        },
      },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          cache: wrapped as unknown as InMemoryLRUCache,
          config: [
            {
              type: 'Node',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'node denied',
            },
            {
              type: 'A',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: 'concrete-bucket',
              message: 'concrete denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const pending = execute({
      schema: s,
      document: parse('{ nodes { secret } }'),
      contextValue: await contextFactory(),
    });
    await previewsReady;
    releaseFirstCommit();
    await concreteStarted;
    const siblingKey = firstCommitKey === nodeKeyA ? nodeKeyB : nodeKeyA;
    await cache.set(siblingKey, [Date.now()], { ttl: 60 });
    releaseSecondCommit();
    await siblingSettled;
    // The rejection write finishes before the failed item settles its shared
    // use. Let that settlement run while the successful item is still held.
    await new Promise<void>(resolve => {
      setImmediate(resolve);
    });
    releaseConcrete();
    releaseSecret();
    const first = await pending;
    expect(first.errors?.some(error => error.message === 'node denied')).toBe(true);
    expect(
      first.data?.nodes?.filter((item: { secret?: string } | null) => item?.secret).length,
    ).toBe(1);
    // A fresh Node identity still shares the concrete ceiling charged above.
    nodes = [{ __typename: 'A', id: 'c' }];
    const later = await execute({
      schema: s,
      document: parse('{ nodes { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(later.errors?.[0]?.message).toBe('concrete denied');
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

  it('does not drain a streamed composite list before the executor pulls it', async () => {
    using cache = new InMemoryLRUCache();
    let pulls = 0;
    const pullsWhenSecretRan: number[] = [];
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node!]! }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          nodes: () => ({
            initialCount: 1,
            async *[Symbol.asyncIterator]() {
              pulls += 1;
              yield { __typename: 'User', id: 'a' };
              pulls += 1;
              yield { __typename: 'User', id: 'b' };
            },
          }),
        },
        User: {
          secret: () => {
            pullsWhenSecretRan.push(pulls);
            return 'secret-a';
          },
        },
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
    expect(result.data).toEqual({
      nodes: [{ secret: 'secret-a' }, { secret: 'secret-a' }],
    });
    expect(pullsWhenSecretRan[0]).toBe(1);
    expect(pulls).toBe(2);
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

  it('handles a nested rejected item before a delayed sibling finishes', async () => {
    using cache = new InMemoryLRUCache();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    let releaseSibling!: () => void;
    const siblingGate = new Promise<void>(resolve => {
      releaseSibling = resolve;
    });
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { rows: [[Node]] }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          rows: () => [
            [Promise.reject(new Error('bad item'))],
            siblingGate.then(() => [{ __typename: 'User' }]),
          ],
        },
        User: { secret: () => 'secret-b' },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    try {
      const pending = execute({
        schema: s,
        document: parse('{ rows { secret } }'),
        contextValue: await contextFactory(),
      });
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(unhandled).toEqual([]);
      releaseSibling();
      const result = await pending;
      expect(result.errors?.[0]?.message).toBe('bad item');
      expect(result.data).toEqual({ rows: [[null], [{ secret: 'secret-b' }]] });
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('does not keep a concrete debit when the interface ceiling refuses', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { id: ID!, secret: String }
        type Query { user: Node! }
        type User implements Node { id: ID!, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: { user: () => ({ __typename: 'User', id: 'u1' }) },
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
    const denied = await execute({
      schema: s,
      document: parse('{ user { ... on User { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(denied.errors?.[0]?.message).toBe('node denied');
    const userKey = await rateLimitCacheKey('user-bucket', 'User.secret');
    expect(await cache.get(userKey)).toBeUndefined();
  });

  it('counts an interface preflight rejection toward the next window', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { node: Node! }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: { node: () => ({ __typename: 'User' }) },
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
              ttl: 180,
              identifier: 'iface-reject',
              message: 'node denied',
            },
            {
              type: 'User',
              field: 'secret',
              max: 5,
              ttl: 180,
              identifier: 'user-reject',
              message: 'user denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const first = await execute({
      schema: s,
      document: parse('{ node { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(first.data).toEqual({ node: { secret: 'secret-a' } });
    await new Promise(resolve => setTimeout(resolve, 120));
    const rejected = await execute({
      schema: s,
      document: parse('{ node { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(rejected.errors?.[0]?.message).toBe('node denied');
    // The first hit has expired, but the rejected attempt is still inside the window.
    await new Promise(resolve => setTimeout(resolve, 100));
    const afterExpiry = await execute({
      schema: s,
      document: parse('{ node { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(afterExpiry.errors?.[0]?.message).toBe('node denied');
  });

  it('does not debit one interface ceiling when another interface refuses', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface A { secret: String }
        interface B { secret: String }
        type Query { node: B! }
        type T implements A & B { secret: String }
      `,
      resolvers: {
        B: { __resolveType: () => 'T' },
        A: { __resolveType: () => 'T' },
        Query: { node: () => ({ __typename: 'T' }) },
        T: { secret: () => 'secret-t' },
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
              type: 'A',
              field: 'secret',
              max: 0,
              ttl: 60_000,
              identifier: 'a-bucket',
              message: 'a denied',
            },
            {
              type: 'B',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: 'b-bucket',
              message: 'b denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const denied = await execute({
      schema: s,
      document: parse('{ node { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(denied.errors?.[0]?.message).toBe('a denied');
    const later = await execute({
      schema: s,
      document: parse('{ node { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(later.errors?.[0]?.message).toBe('a denied');
    const bKey = await rateLimitCacheKey('b-bucket', 'B.secret');
    expect(await cache.get(bKey)).toBeUndefined();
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

  it('refunds an earlier ceiling debit when a later check throws', async () => {
    using cache = new InMemoryLRUCache();
    const nodeKey = await rateLimitCacheKey('throw-node', 'Node.secret');
    const wrapped = {
      get: cache.get.bind(cache),
      set: async (key: string, value: unknown, options?: { ttl?: number }) => {
        if (
          key !== nodeKey &&
          key !== `${nodeKey}:refunds` &&
          Array.isArray(value) &&
          value.length > 0
        ) {
          throw new Error('concrete cache failed');
        }
        await cache.set(key, value, options);
      },
      delete: cache.delete.bind(cache),
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
    };
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { id: ID!, secret: String }
        type Query { node: Node! }
        type User implements Node { id: ID!, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: { node: () => ({ __typename: 'User', id: 'u1' }) },
        User: { secret: () => 'secret-a' },
      },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          cache: wrapped as unknown as InMemoryLRUCache,
          config: [
            {
              type: 'Node',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: 'throw-node',
              message: 'node denied',
            },
            {
              type: 'User',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 'user denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const failed = await execute({
      schema: s,
      document: parse('{ node { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(failed.errors?.[0]?.message).toBe('concrete cache failed');
    expect(await effectiveBucket(cache, nodeKey)).toEqual([]);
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

  it('refunds a parent-dependent admit after a refused preview', async () => {
    using cache = new InMemoryLRUCache();
    const nodeKey = await rateLimitCacheKey('u1', 'Node.secret');
    let nodeGets = 0;
    const wrapped = {
      get: async (key: string) => {
        if (key === nodeKey) {
          nodeGets += 1;
          if (nodeGets === 1) {
            return [Date.now()];
          }
          // Capacity returns after the refused preview and before the
          // accounting write.
          await cache.set(nodeKey, [], { ttl: 60 });
        }
        return cache.get(key);
      },
      set: cache.set.bind(cache),
      delete: cache.delete.bind(cache),
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
    };
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { id: ID!, secret: String }
        type Query { node: Node! }
        type User implements Node { id: ID!, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: { node: () => ({ __typename: 'User', id: 'u1' }) },
        User: { secret: () => 'secret-a' },
      },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          cache: wrapped as InMemoryLRUCache,
          config: [
            {
              type: 'Node',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: '{$this.id}',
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
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const denied = await execute({
      schema: s,
      document: parse('{ node { ... on User { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(denied.errors?.[0]?.message).toBe('node denied');
    expect(await effectiveBucket(cache, nodeKey)).toEqual([]);
  });

  it('settles later shared keys when one refund throws', async () => {
    using cache = new InMemoryLRUCache();
    const aKey = await rateLimitCacheKey('a-bucket', 'A.secret');
    const bKey = await rateLimitCacheKey('b-bucket', 'B.secret');
    let aRefundFailed = false;
    const wrapped = {
      get: cache.get.bind(cache),
      set: async (key: string, value: unknown, options?: { ttl?: number }) => {
        if (
          key !== aKey &&
          key !== bKey &&
          key !== `${aKey}:refunds` &&
          key !== `${bKey}:refunds` &&
          Array.isArray(value) &&
          value.length > 0
        ) {
          throw new Error('user cache failed');
        }
        if (key === `${aKey}:refunds`) {
          aRefundFailed = true;
          throw new Error('refund failed');
        }
        await cache.set(key, value, options);
      },
      delete: cache.delete.bind(cache),
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
    };
    const schema = makeExecutableSchema({
      typeDefs: `
        interface A { id: ID!, secret: String }
        interface B { id: ID!, secret: String }
        type Query { node: B! }
        type T implements A & B { id: ID!, secret: String }
      `,
      resolvers: {
        A: { __resolveType: () => 'T' },
        B: { __resolveType: () => 'T' },
        Query: { node: () => ({ __typename: 'T', id: 't1' }) },
        T: { secret: () => 'secret-t' },
      },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          cache: wrapped as unknown as InMemoryLRUCache,
          config: [
            {
              type: 'A',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: 'a-bucket',
              message: 'a denied',
            },
            {
              type: 'B',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: 'b-bucket',
              message: 'b denied',
            },
            {
              type: 'T',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: '{$this.id}',
              message: 't denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const failed = await execute({
      schema: s,
      document: parse('{ node { ... on A { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(failed.errors?.[0]?.message).toBe('user cache failed');
    expect(aRefundFailed).toBe(true);
    expect(await effectiveBucket(cache, bKey)).toEqual([]);
  });

  it('keeps a rejected streamed item from hiding the next item', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node] }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          nodes: () => {
            let step = 0;
            return {
              [Symbol.asyncIterator]() {
                return {
                  next: async () => {
                    step += 1;
                    if (step === 1) {
                      return { done: false, value: Promise.reject(new Error('bad item')) };
                    }
                    if (step === 2) {
                      return { done: false, value: { __typename: 'User' } };
                    }
                    return { done: true, value: undefined };
                  },
                };
              },
            };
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
    expect(result.errors?.[0]?.message).toBe('bad item');
    expect(result.data).toEqual({ nodes: [null, { secret: 'secret-b' }] });
  });

  it('forwards abort to a pending non-generator pull', async () => {
    using cache = new InMemoryLRUCache();
    let returned = false;
    let releasePull!: () => void;
    const pull = new Promise<void>(resolve => {
      releasePull = resolve;
    });
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node!]! }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          nodes: () => ({
            [Symbol.asyncIterator]() {
              return {
                next: () =>
                  pull.then(() => ({
                    done: false,
                    value: { __typename: 'User' },
                  })),
                return: async () => {
                  returned = true;
                  releasePull();
                  return { done: true, value: undefined };
                },
              };
            },
          }),
        },
        User: { secret: () => 'secret-a' },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const abort = new AbortController();
    // The executor reads `signal`. Envelop types this call as ExecutionArgs,
    // which does not declare that field.
    const execArgs: Parameters<typeof execute>[0] & { signal: AbortSignal } = {
      schema: s,
      document: parse('{ nodes { secret } }'),
      contextValue: await contextFactory(),
      signal: abort.signal,
    };
    const pending = execute(execArgs);
    await new Promise(resolve => setTimeout(resolve, 20));
    abort.abort();
    await pending.catch(() => undefined);
    expect(returned).toBe(true);
  });

  it('records runtime types for an inner async list', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { rows: [[Node]] }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          rows: () => [
            {
              async *[Symbol.asyncIterator]() {
                yield { __typename: 'User' };
              },
            },
          ],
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
              max: 5,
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
      document: parse('{ rows { ... on User { secret } } }'),
      contextValue: await contextFactory(),
    });
    expect(result.errors?.[0]?.message).toBe('node denied');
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

  it('closes a streamed producer when the pull fails', async () => {
    using cache = new InMemoryLRUCache();
    let returned = false;
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node] }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          nodes: () => ({
            [Symbol.asyncIterator]() {
              return {
                next: async () => {
                  throw new Error('pull failed');
                },
                return: async () => {
                  returned = true;
                  return { done: true, value: undefined };
                },
              };
            },
          }),
        },
        User: { secret: () => 'secret-a' },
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
    expect(result.errors?.[0]?.message).toBe('pull failed');
    expect(returned).toBe(true);
  });

  it('reads a frozen streamed iterator result', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node] }
        type User implements Node { secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          nodes: () => {
            let step = 0;
            return {
              [Symbol.asyncIterator]() {
                return {
                  next: async () => {
                    step += 1;
                    if (step === 1) {
                      return Object.freeze({
                        done: false,
                        value: Promise.resolve({ __typename: 'User' }),
                      });
                    }
                    return { done: true, value: undefined };
                  },
                };
              },
            };
          },
        },
        User: { secret: () => 'secret-a' },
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
    expect(result).toEqual({ data: { nodes: [{ secret: 'secret-a' }] } });
  });

  it('lets a ready promised list item run before a slow sibling settles', async () => {
    using cache = new InMemoryLRUCache();
    let releaseSlow!: () => void;
    const slow = new Promise<void>(resolve => {
      releaseSlow = resolve;
    });
    let readySecretRan = false;
    const schema = makeExecutableSchema({
      typeDefs: `
        type Query { nodes: [User!]! }
        type User { secret: String }
      `,
      resolvers: {
        Query: {
          nodes: () => [slow.then(() => ({ id: 'slow' })), Promise.resolve({ id: 'ready' })],
        },
        User: {
          secret: (parent: { id: string }) => {
            if (parent.id === 'ready') {
              readySecretRan = true;
              releaseSlow();
            }
            return parent.id;
          },
        },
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
    expect(readySecretRan).toBe(true);
    expect(result).toEqual({ data: { nodes: [{ secret: 'slow' }, { secret: 'ready' }] } });
  });

  it('refunds an abandoned debit after its recovery lease expires', async () => {
    using cache = new InMemoryLRUCache();
    const nodeKey = await rateLimitCacheKey('recover-node', 'Query.foo');
    const stamp = Date.now();
    await cache.set(nodeKey, [stamp], { ttl: 60 });
    await cache.set(
      `${nodeKey}:pending:abandoned`,
      {
        receipt: {
          cacheKey: nodeKey,
          bucket: 'recover',
          windowMs: 60_000,
          timestamp: stamp,
          cost: 1,
          pendingId: 'abandoned',
        },
        expiresAt: Date.now() - 1,
      },
      { ttl: 60 },
    );
    await cache.set(`${nodeKey}:pending-index`, ['abandoned'], { ttl: 60 });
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
              identifier: 'recover-node',
              message: 'foo denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse('{ foo }'),
      contextValue: await contextFactory(),
    });
    expect(result).toEqual({ data: { foo: 'bar' } });
    expect(await effectiveBucket(cache, nodeKey)).toHaveLength(1);
    expect(await cache.get(`${nodeKey}:pending:abandoned`)).toBeUndefined();
  });

  it('keeps a failed refund recoverable after the request ends', async () => {
    using cache = new InMemoryLRUCache();
    const aKey = await rateLimitCacheKey('a-bucket', 'A.secret');
    let refundBlocked = true;
    const wrapped = {
      get: cache.get.bind(cache),
      set: async (key: string, value: unknown, options?: { ttl?: number }) => {
        if (refundBlocked && key === `${aKey}:refunds`) {
          throw new Error('refund failed');
        }
        if (
          key !== aKey &&
          !key.startsWith(`${aKey}:`) &&
          Array.isArray(value) &&
          value.length > 0
        ) {
          throw new Error('later cache failed');
        }
        await cache.set(key, value, options);
      },
      delete: cache.delete.bind(cache),
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
    };
    const schema = makeExecutableSchema({
      typeDefs: `
        interface A { secret: String }
        type Query { node: A! }
        type T implements A { secret: String }
      `,
      resolvers: {
        A: { __resolveType: () => 'T' },
        Query: { node: () => ({ __typename: 'T' }) },
        T: { secret: () => 'secret-t' },
      },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          cache: wrapped as unknown as InMemoryLRUCache,
          config: [
            {
              type: 'A',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: 'a-bucket',
              message: 'a denied',
            },
            {
              type: 'T',
              field: 'secret',
              max: 1,
              ttl: 60_000,
              identifier: 't-bucket',
              message: 't denied',
            },
          ],
        }),
      ],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const failed = await execute({
      schema: s,
      document: parse('{ node { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(failed.errors?.[0]?.message).toBe('later cache failed');
    const pending = await cache.getKeysByPrefix(`${aKey}:pending:`);
    expect(pending).toHaveLength(1);
    const stored = (await cache.get(pending[0]!)) as { expiresAt: number };
    await cache.set(pending[0]!, { ...stored, expiresAt: Date.now() - 1 }, { ttl: 60 });
    refundBlocked = false;
    const recovered = await execute({
      schema: s,
      document: parse('{ node { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(recovered.errors?.[0]?.message).toBe('later cache failed');
    expect(await effectiveBucket(cache, aKey)).toEqual([]);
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

  it('keeps a peer admission when a portable refund races the next write', async () => {
    using cache = new InMemoryLRUCache();
    const nodeKey = await rateLimitCacheKey('node-bucket', 'Node.secret');
    const userKey = await rateLimitCacheKey('user-bucket', 'User.secret');
    const peerStamp = Date.now();
    const wrapped = {
      get: cache.get.bind(cache),
      set: async (key: string, value: unknown, options?: { ttl?: number }) => {
        if (key === userKey && Array.isArray(value) && value.length > 0) {
          throw new Error('user cache failed');
        }
        if (key === `${nodeKey}:refunds`) {
          const current = ((await cache.get(nodeKey)) as number[] | undefined) ?? [];
          await cache.set(nodeKey, [...current, peerStamp], options);
        }
        await cache.set(key, value, options);
      },
      delete: cache.delete.bind(cache),
      getKeysByPrefix: cache.getKeysByPrefix.bind(cache),
    };
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { id: ID!, secret: String }
        type Query { node: Node! }
        type User implements Node { id: ID!, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: { node: () => ({ __typename: 'User', id: 'u1' }) },
        User: { secret: () => 'secret-a' },
      },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          cache: wrapped as unknown as InMemoryLRUCache,
          config: [
            {
              type: 'Node',
              field: 'secret',
              max: 1,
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
    const failed = await execute({
      schema: s,
      document: parse('{ node { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(failed.errors?.[0]?.message).toBe('user cache failed');
    expect(
      (((await cache.get(nodeKey)) as Array<number | { t: number }> | undefined) ?? []).map(
        entry => (typeof entry === 'number' ? entry : entry.t),
      ),
    ).toContain(peerStamp);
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

  it('lets a ready inner list item run before a slow sibling settles', async () => {
    using cache = new InMemoryLRUCache();
    let releaseSlow!: () => void;
    const slow = new Promise<void>(resolve => {
      releaseSlow = resolve;
    });
    let readySecretRan = false;
    const schema = makeExecutableSchema({
      typeDefs: `
        type Query { rows: [[User!]!]! }
        type User { secret: String }
      `,
      resolvers: {
        Query: {
          rows: () => [[slow.then(() => ({ id: 'slow' })), Promise.resolve({ id: 'ready' })]],
        },
        User: {
          secret: (parent: { id: string }) => {
            if (parent.id === 'ready') {
              readySecretRan = true;
              releaseSlow();
            }
            return parent.id;
          },
        },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache, config: [] })],
    });
    const { schema: s, execute, contextFactory } = getEnveloped({});
    const result = await execute({
      schema: s,
      document: parse('{ rows { secret } }'),
      contextValue: await contextFactory(),
    });
    expect(readySecretRan).toBe(true);
    expect(result).toEqual({ data: { rows: [[{ secret: 'slow' }, { secret: 'ready' }]] } });
  });

  it('lets a ready streamed item run before a delayed first item settles', async () => {
    using cache = new InMemoryLRUCache();
    let releaseFirst!: () => void;
    const first = new Promise<void>(resolve => {
      releaseFirst = resolve;
    });
    let readySecretRan = false;
    const schema = makeExecutableSchema({
      typeDefs: `
        interface Node { secret: String }
        type Query { nodes: [Node!]! }
        type User implements Node { id: String, secret: String }
      `,
      resolvers: {
        Node: { __resolveType: () => 'User' },
        Query: {
          nodes: () => {
            let step = 0;
            return {
              [Symbol.asyncIterator]() {
                return {
                  next: async () => {
                    step += 1;
                    if (step === 1) {
                      return {
                        done: false,
                        value: first.then(() => ({ __typename: 'User', id: 'slow' })),
                      };
                    }
                    if (step === 2) {
                      return { done: false, value: { __typename: 'User', id: 'ready' } };
                    }
                    return { done: true, value: undefined };
                  },
                };
              },
            };
          },
        },
        User: {
          secret: (parent: { id: string }) => {
            if (parent.id === 'ready') {
              readySecretRan = true;
              releaseFirst();
            }
            return parent.id;
          },
        },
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
    expect(readySecretRan).toBe(true);
    expect(result).toEqual({ data: { nodes: [{ secret: 'slow' }, { secret: 'ready' }] } });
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
