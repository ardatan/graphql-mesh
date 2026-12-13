/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { directiveSDL, graphQLEnginePlugin } from './helpers.js';

describe.each(['config', 'directive'] as const)('%s parent object', mode => {
  it('keys a nested field by $this on the parent, not the operation root value', async () => {
    using cache = new InMemoryLRUCache();
    const secret = jest.fn((parent: { id: string }) => `secret-${parent.id}`);
    const schema = makeExecutableSchema({
      typeDefs: `
        ${directiveSDL}
        type Query { users: [User!]! }
        type User {
          id: ID!
          secret: String ${
            mode === 'directive'
              ? '@rateLimit(max: 1, window: "1m", identifier: "{$this.id}", message: "Limited {$this.id}")'
              : ''
          }
        }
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
          config:
            mode === 'config'
              ? [
                  {
                    type: 'User',
                    field: 'secret',
                    max: 1,
                    ttl: 60_000,
                    identifier: '{$this.id}',
                    message: 'Limited {$this.id}',
                  },
                ]
              : [],
        }),
      ],
    });
    const { execute, contextFactory } = getEnveloped({});
    const run = async () =>
      execute({
        schema,
        document: parse('{ users { secret } }'),
        rootValue: { id: 'root' },
        contextValue: await contextFactory(),
      });

    expect(await run()).toEqual({
      data: { users: [{ secret: 'secret-a' }, { secret: 'secret-b' }] },
    });
    expect(secret).toHaveBeenCalledTimes(2);

    const limited = await run();
    expect(limited.errors?.map(error => error.message).sort()).toEqual(['Limited a', 'Limited b']);
    expect(limited.errors?.map(error => error.path)).toEqual([
      ['users', 0, 'secret'],
      ['users', 1, 'secret'],
    ]);
    expect(secret).toHaveBeenCalledTimes(2);
    expect(await cache.getKeysByPrefix('rate-limit:')).toHaveLength(2);
  });
});
