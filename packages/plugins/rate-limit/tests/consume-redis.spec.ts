/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import RedisCache from '@graphql-mesh/cache-redis';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin (atomic Redis consume)', () => {
  it('does not over-admit concurrent requests on shared Redis mock', async () => {
    using cache = new RedisCache({
      log: { debug() {}, error() {}, info() {}, warn() {} } as never,
    });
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
              max: 50,
              ttl: 60_000,
              identifier: 'shared-client',
            },
          ],
        }),
      ],
    });

    const run = async () => {
      const { schema: s, execute, contextFactory } = getEnveloped({});
      return execute({
        schema: s,
        document: parse('{ foo }'),
        contextValue: await contextFactory(),
      });
    };

    const results = await Promise.all(Array.from({ length: 60 }, () => run()));
    const admitted = results.filter(r => r.data?.foo === 'bar' && !r.errors).length;
    const limited = results.filter(r => r.errors?.length).length;
    expect(admitted).toBe(50);
    expect(limited).toBe(10);
  });
});
