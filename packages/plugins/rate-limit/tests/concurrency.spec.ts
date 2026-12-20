/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { createQuery, graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin', () => {
  it('runs independent buckets concurrently and retains visit order for errors', async () => {
    using cache = new InMemoryLRUCache();
    const execute = createQuery({ cache, mode: 'config', field: '*', identifier: 'viewer' });
    expect(await execute({}, {}, '{ foo }')).toEqual({ data: { foo: 'bar' } });
    const [fooKey] = await cache.getKeysByPrefix('rate-limit:');
    expect(await execute({}, {}, '{ bar }')).toEqual({ data: { bar: 'baz' } });
    const originalGet = cache.get.bind(cache);
    const firstRead = Promise.withResolvers<void>();
    let reads = 0;
    let readsAtRelease = 0;
    let fooStarted = false;
    let barStarted = false;
    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        readsAtRelease = reads;
        firstRead.resolve();
      }
    };
    jest.spyOn(cache, 'get').mockImplementation(async key => {
      reads++;
      if (key === fooKey) {
        fooStarted = true;
        if (barStarted) {
          setImmediate(release);
        }
        await firstRead.promise;
      } else {
        barStarted = true;
        if (fooStarted) {
          setImmediate(release);
        }
      }
      return originalGet(key);
    });
    // Avoid leaving a blocked read if concurrency regresses.
    const fallback = setTimeout(release, 5_000);
    try {
      const limited = await execute({}, {}, '{ foo bar }');
      expect(readsAtRelease).toBeGreaterThanOrEqual(2);
      expect(fooStarted && barStarted).toBe(true);
      expect(limited.errors?.map(error => error.path)).toEqual([['foo'], ['bar']]);
    } finally {
      clearTimeout(fallback);
      release();
    }
  }, 10_000);

  it.each([false, true])(
    'enforces a shared bucket across concurrent requests with async cache %j',
    async asyncCache => {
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
            cache: asyncCache
              ? {
                  get: async key => cache.get(key),
                  set: async (...args: Parameters<typeof cache.set>) => cache.set(...args),
                  delete: async key => cache.delete(key),
                  getKeysByPrefix: async prefix => cache.getKeysByPrefix(prefix),
                }
              : cache,
            config: [
              {
                type: 'Query',
                field: 'foo',
                max: 1,
                ttl: 5000,
                identifier: '{$context.userId}',
              },
            ],
          }),
        ],
      });
      const results = await Promise.all(
        Array.from({ length: 10 }, async () => {
          const { schema, execute, contextFactory } = getEnveloped({ userId: 'one-viewer' });
          return execute({
            schema,
            document: parse('{ foo }'),
            contextValue: await contextFactory(),
          });
        }),
      );
      expect(results.filter(result => result.data?.foo === 'bar')).toHaveLength(1);
      expect(results.filter(result => result.errors?.length)).toHaveLength(9);
    },
  );
});
