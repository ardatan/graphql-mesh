/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { directiveSDL, graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (role rules)', () => {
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
});
