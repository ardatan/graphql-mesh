/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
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
