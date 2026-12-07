/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin', () => {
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
