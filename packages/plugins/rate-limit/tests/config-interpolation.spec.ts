/* eslint-disable import/no-extraneous-dependencies */
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { createQuery, graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin', () => {
  it('should accept $context identifiers alongside legacy {context.*}', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          foo: String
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
              identifier: '{$context.userId}',
            },
          ],
          cache,
        }),
      ],
    });
    const executeQuery = async () => {
      const { schema, execute, parse, contextFactory } = getEnveloped({
        userId: 'dollar-user',
      });
      return execute({
        schema,
        document: parse(/* GraphQL */ `
          {
            foo
          }
        `),
        contextValue: await contextFactory(),
      });
    };
    expect(await executeQuery()).toEqual({ data: { foo: 'bar' } });
    const limited = await executeQuery();
    expect(limited.data?.foo).toBeFalsy();
    expect(limited.errors?.[0]?.message).toBe('Rate limit of "Query.foo" exceeded');
  });

  it('should bucket by $request.headers...->first and support ?? fallbacks', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          foo: String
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
              identifier:
                '{$request.headers.authorization->first ?? $request.headers["x-forwarded-for"]->first ?? "anonymous"}',
            },
          ],
          cache,
        }),
      ],
    });
    const executeWithHeaders = async (headers: Headers) => {
      const { schema, execute, parse, contextFactory } = getEnveloped({
        request: { headers },
      });
      return execute({
        schema,
        document: parse(/* GraphQL */ `
          {
            foo
          }
        `),
        contextValue: await contextFactory(),
      });
    };

    const authHeaders = new Headers({ authorization: 'Bearer tenant-a' });
    expect(await executeWithHeaders(authHeaders)).toEqual({ data: { foo: 'bar' } });
    const limitedAuth = await executeWithHeaders(authHeaders);
    expect(limitedAuth.data?.foo).toBeFalsy();
    expect(limitedAuth.errors?.[0]?.message).toBe('Rate limit of "Query.foo" exceeded');
    expect(JSON.stringify(limitedAuth)).not.toContain('Bearer tenant-a');

    const forwardedHeaders = new Headers({ 'x-forwarded-for': '203.0.113.10' });
    expect(await executeWithHeaders(forwardedHeaders)).toEqual({ data: { foo: 'bar' } });
    const limitedForwarded = await executeWithHeaders(forwardedHeaders);
    expect(limitedForwarded.errors?.[0]?.message).toBe('Rate limit of "Query.foo" exceeded');

    const emptyHeaders = new Headers();
    expect(await executeWithHeaders(emptyHeaders)).toEqual({ data: { foo: 'bar' } });
    const limitedAnonymous = await executeWithHeaders(emptyHeaders);
    expect(limitedAnonymous.errors?.[0]?.message).toBe('Rate limit of "Query.foo" exceeded');
  });

  it('should include $args in the identifier bucket key', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          foo(id: ID!): String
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
              identifier: '{$context.userId}:{$args.id}',
            },
          ],
          cache,
        }),
      ],
    });
    const executeQuery = async (id: string) => {
      const { schema, execute, parse, contextFactory } = getEnveloped({
        userId: 'viewer-1',
      });
      return execute({
        schema,
        document: parse(/* GraphQL */ `
          query ($id: ID!) {
            foo(id: $id)
          }
        `),
        variableValues: { id },
        contextValue: await contextFactory(),
      });
    };

    expect(await executeQuery('a')).toEqual({ data: { foo: 'bar' } });
    const limitedA = await executeQuery('a');
    expect(limitedA.data?.foo).toBeFalsy();
    expect(limitedA.errors?.[0]?.message).toBe('Rate limit of "Query.foo" exceeded');

    expect(await executeQuery('b')).toEqual({ data: { foo: 'bar' } });
  });

  describe.each(['config', 'directive'] as const)('%s variable coercion', mode => {
    it('uses selected operation defaults for identifier and message interpolation', async () => {
      using cache = new InMemoryLRUCache();
      const execute = createQuery({
        cache,
        mode,
        identifier: '{$args.id ?? "missing"}',
        message: 'Limited {$args.id ?? "missing"}',
      });
      const query = /* GraphQL */ `
        query Other($id: ID = "other") {
          foo(id: $id)
        }
        query Selected($id: ID = "a") {
          foo(id: $id)
        }
      `;
      expect(await execute({}, {}, query, 'Selected')).toEqual({ data: { foo: 'bar' } });
      const limited = await execute({}, { id: 'a' }, query, 'Selected');
      expect(limited.errors?.[0]?.message).toBe('Limited a');
      expect(limited.errors?.[0]?.path).toEqual(['foo']);
      expect(await execute({}, { id: 'b' }, query, 'Selected')).toEqual({
        data: { foo: 'bar' },
      });
      expect((await execute({}, {}, query, 'Selected')).errors?.[0]?.message).toBe('Limited a');
      expect(await cache.getKeysByPrefix('rate-limit:')).toHaveLength(2);
    });

    it.each([
      { name: 'missing required variable', variables: {} },
      { name: 'null required variable', variables: { id: null } },
      { name: 'invalid ID variable', variables: { id: {} } },
    ])('preserves GraphQL errors for $name without consuming quota', async ({ variables }) => {
      using cache = new InMemoryLRUCache();
      const execute = createQuery({
        cache,
        mode,
        identifier: '{$args.id ?? "missing"}',
        message: 'Limited {$args.id ?? "missing"}',
      });
      const query = 'query Required($id: ID!) { foo(id: $id) }';
      const invalid = await execute({}, variables, query);
      expect(invalid.errors).toHaveLength(1);
      expect(invalid.errors?.[0]?.message).toContain('Variable "$id"');
      expect(invalid.errors?.[0]?.message).not.toContain('Limited');
      expect(await cache.getKeysByPrefix('rate-limit:')).toHaveLength(0);
      expect(await execute({}, { id: 'a' }, query)).toEqual({ data: { foo: 'bar' } });
      const repeatedInvalid = await execute({}, variables, query);
      expect(repeatedInvalid.errors?.[0]?.message).toBe(invalid.errors?.[0]?.message);
      expect(await cache.getKeysByPrefix('rate-limit:')).toHaveLength(1);
      expect((await execute({}, { id: 'a' }, query)).errors?.[0]?.message).toBe('Limited a');
    });
  });
});
