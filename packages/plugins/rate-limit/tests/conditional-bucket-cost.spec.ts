/* eslint-disable import/no-extraneous-dependencies */
import { defaultFieldResolver, parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { effectiveBucket, rateLimitCacheKey } from './conditional-helpers.js';
import { graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (bucket cost and identity)', () => {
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
