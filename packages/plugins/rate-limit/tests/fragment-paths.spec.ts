/* eslint-disable import/no-extraneous-dependencies */
import { parse, validate } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { directiveSDL, graphQLEnginePlugin } from './helpers.js';

function createExecution(cache: InMemoryLRUCache, mode: 'config' | 'directive') {
  const schema = makeExecutableSchema({
    typeDefs: `
      ${directiveSDL}
      type Query { user: User }
      type User {
        name: String ${mode === 'directive' ? '@rateLimit(max: 1, window: "1m")' : ''}
      }
    `,
    resolvers: { Query: { user: () => ({ name: 'Ada' }) } },
  });
  const getEnveloped = envelop({
    plugins: [
      graphQLEnginePlugin,
      useSchema(schema),
      useMeshRateLimit({
        cache,
        config: mode === 'config' ? [{ type: 'User', field: 'name', max: 1, ttl: 60_000 }] : [],
      }),
    ],
  });
  return async (query: string) => {
    const { execute, contextFactory } = getEnveloped({});
    return execute({ schema, document: parse(query), contextValue: await contextFactory() });
  };
}

describe.each(['config', 'directive'] as const)('%s fragment response paths', mode => {
  it('rejects an exponential aliased fragment tree before charging or execution', async () => {
    using cache = new InMemoryLRUCache();
    const next = jest.fn(() => null);
    const foo = jest.fn(() => 'bar');
    const schema = makeExecutableSchema({
      typeDefs: `
        ${directiveSDL}
        type Query {
          next: Query
          foo: String ${mode === 'directive' ? '@rateLimit(max: 1, window: "1m")' : ''}
        }
      `,
      resolvers: { Query: { next, foo } },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          cache,
          config: mode === 'config' ? [{ type: 'Query', field: 'foo', max: 1, ttl: 60_000 }] : [],
        }),
      ],
    });
    const fragments = ['fragment F0 on Query { foo }'];
    for (let index = 1; index <= 30; index++) {
      fragments.push(
        `fragment F${index} on Query {
          left: next { ...F${index - 1} }
          right: next { ...F${index - 1} }
        }`,
      );
    }
    const { execute, contextFactory } = getEnveloped({});
    const document = parse(`{ ...F30 } ${fragments.join('\n')}`);
    const contextValue = await contextFactory();
    const start = performance.now();
    const result = await execute({ schema, document, contextValue });
    expect(performance.now() - start).toBeLessThan(2_000);
    expect(result.errors).toHaveLength(1);
    expect(result.errors?.[0]?.extensions).toMatchObject({
      code: 'RATE_LIMIT_QUERY_TOO_COMPLEX',
      http: { status: 400 },
    });
    expect(result.data).toBeUndefined();
    expect(next).not.toHaveBeenCalled();
    expect(foo).not.toHaveBeenCalled();
    expect(await cache.getKeysByPrefix('rate-limit:')).toHaveLength(0);
    expect(await execute({ schema, document: parse('{ foo }'), contextValue })).toEqual({
      data: { foo: 'bar' },
    });
  });

  it.each(mode === 'directive' ? [false, true] : [false])(
    'does not skip argument buckets in exclusive branches with identityArgs %j',
    async identityArgs => {
      using cache = new InMemoryLRUCache();
      const directiveOptions = identityArgs ? 'identityArgs: ["id"]' : 'identifier: "{$args.id}"';
      const schema = makeExecutableSchema({
        typeDefs: `
          ${directiveSDL}
          type Query { node: Node }
          union Node = Decoy | Target
          type Decoy { common: Common }
          type Target { common: Common }
          type Common {
            foo(id: ID!): String ${
              mode === 'directive'
                ? `@rateLimit(max: 1, window: "1m", ${directiveOptions}, message: "Limited {$args.id}")`
                : ''
            }
          }
        `,
        resolvers: {
          Query: { node: () => ({ __typename: 'Target', common: {} }) },
          Common: { foo: (_root, { id }) => id },
        },
      });
      const getEnveloped = envelop({
        plugins: [
          graphQLEnginePlugin,
          useSchema(schema),
          useMeshRateLimit({
            cache,
            config:
              mode === 'config'
                ? [
                    {
                      type: 'Common',
                      field: 'foo',
                      max: 1,
                      ttl: 60_000,
                      identifier: '{$args.id}',
                      message: 'Limited {$args.id}',
                    },
                  ]
                : [],
          }),
        ],
      });
      const run = async (decoy: string) => {
        const document = parse(`{
          node {
            ... on Decoy { common { result: foo(id: "${decoy}") } }
            ... on Target { common { result: foo(id: "target") } }
          }
        }`);
        expect(validate(schema, document)).toEqual([]);
        const { execute, contextFactory } = getEnveloped({});
        return execute({ schema, document, contextValue: await contextFactory() });
      };
      expect(await run('decoy-a')).toEqual({ data: { node: { common: { result: 'target' } } } });
      const limited = await run('decoy-b');
      expect(limited.errors?.[0]?.message).toBe('Limited target');
      expect(limited.errors?.[0]?.path).toEqual(['node', 'common', 'result']);
      // Nonmatching `... on Decoy` must not charge; only the runtime Target bucket is used.
      expect(await cache.getKeysByPrefix('rate-limit:')).toHaveLength(1);
    },
  );

  it.each([
    {
      query: '{ user { ...F } } fragment F on User { name }',
      data: { user: { name: 'Ada' } },
      path: ['user', 'name'],
    },
    {
      query: '{ outer: user { ...F } } fragment F on User { inner: name }',
      data: { outer: { inner: 'Ada' } },
      path: ['outer', 'inner'],
    },
    {
      query:
        '{ user { ...Outer } } fragment Outer on User { ...Inner } fragment Inner on User { name }',
      data: { user: { name: 'Ada' } },
      path: ['user', 'name'],
    },
    {
      query: '{ user { name } user { ...F } } fragment F on User { name }',
      data: { user: { name: 'Ada' } },
      path: ['user', 'name'],
    },
  ])('uses the fragment spread ancestry for $query', async ({ query, data, path }) => {
    using cache = new InMemoryLRUCache();
    const execute = createExecution(cache, mode);
    expect(await execute(query)).toEqual({ data });
    const limited = await execute(query);
    expect(limited.errors).toHaveLength(1);
    expect(limited.errors?.[0]?.path).toEqual(path);
  });

  it('distinguishes a fragment reused under different parent aliases', async () => {
    using cache = new InMemoryLRUCache();
    const execute = createExecution(cache, mode);
    const query = '{ first: user { ...F } second: user { ...F } } fragment F on User { name }';
    const limited = await execute(query);
    expect(limited.errors?.map(error => error.path)).toEqual([['second', 'name']]);
    const repeated = await execute(query);
    expect(repeated.errors?.map(error => error.path)).toEqual([
      ['first', 'name'],
      ['second', 'name'],
    ]);
  });
});
