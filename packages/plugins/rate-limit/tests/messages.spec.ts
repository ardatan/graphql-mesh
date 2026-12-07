/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin', () => {
  it.each([
    {
      name: 'Fetch request headers',
      context: {
        request: new Request('http://localhost/graphql', {
          headers: { authorization: 'Bearer private-token', 'x-public-label': 'catalog' },
        }),
        tenant: 'acme',
      },
      label: 'catalog',
      tenant: 'acme',
    },
    {
      name: 'legacy header arrays',
      context: {
        headers: { authorization: ['Bearer private-token'], 'X-Public-Label': ['store'] },
        tenant: '',
      },
      label: 'store',
      tenant: '',
    },
    {
      name: 'missing public header',
      context: {
        request: new Request('http://localhost/graphql', {
          headers: { authorization: 'Bearer private-token' },
        }),
      },
      label: 'public',
      tenant: 'none',
    },
  ])('interpolates args and $name in a custom message', async ({ context, label, tenant }) => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          foo(q: String!): String
        }
      `,
      resolvers: {
        Query: {
          foo: () => 'bar',
        },
      },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          config: [
            {
              type: 'Query',
              field: 'foo',
              max: 1,
              ttl: 5000,
              identifier: '{$request.headers.authorization->first}:{$args.q}',
              message:
                'Too many searches for {$args.q} on {$request.headers["x-public-label"]->first ?? "public"} (tenant {$context.tenant ?! "none"})',
            },
          ],
          cache,
        }),
      ],
    });
    const executeQuery = async () => {
      const { schema, execute, parse, contextFactory } = getEnveloped(context);
      return execute({
        schema,
        document: parse(/* GraphQL */ `
          query ($q: String!) {
            foo(q: $q)
          }
        `),
        variableValues: { q: 'guitars' },
        contextValue: await contextFactory(),
      });
    };
    expect(await executeQuery()).toEqual({ data: { foo: 'bar' } });
    const limited = await executeQuery();
    expect(limited.errors?.[0]?.message).toBe(
      `Too many searches for guitars on ${label} (tenant ${tenant})`,
    );
    expect(JSON.stringify(limited)).not.toContain('private-token');
  });

  it('does not expose the bucket key as a special message variable', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          foo: String
        }
      `,
      resolvers: { Query: { foo: () => 'bar' } },
    });
    const getEnveloped = envelop({
      plugins: [
        graphQLEnginePlugin,
        useSchema(schema),
        useMeshRateLimit({
          config: [
            {
              type: 'Query',
              field: 'foo',
              max: 1,
              ttl: 5000,
              identifier: '{$request.headers.authorization->first}',
              message: '{$id ?? "hidden"}:{$identifier ?? "hidden"}:{id}:{identifier}',
            },
          ],
          cache,
        }),
      ],
    });
    const executeQuery = async () => {
      const { schema, execute, contextFactory } = getEnveloped({
        request: new Request('http://localhost/graphql', {
          headers: { authorization: 'Bearer private-token' },
        }),
      });
      return execute({
        schema,
        document: parse('{ foo }'),
        contextValue: await contextFactory(),
      });
    };
    expect(await executeQuery()).toEqual({ data: { foo: 'bar' } });
    const limited = await executeQuery();
    expect(limited.errors?.[0]?.message).toBe('hidden:hidden::');
    expect(JSON.stringify(limited)).not.toContain('private-token');
  });
});
