/* eslint-disable import/no-extraneous-dependencies */
import * as graphql from 'graphql';
import { envelop, useEngine, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { contextFor, createQuery, graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin', () => {
  it('rejects the whole operation before running resolvers when a field is limited', async () => {
    using cache = new InMemoryLRUCache();
    const foo = jest.fn(() => 'FOO');
    const bar = jest.fn(() => 'BAR');
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          foo: String
          bar: String
        }
      `,
      resolvers: {
        Query: {
          foo,
          bar,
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
              ttl: 1000,
              identifier: '{context.userId}',
            },
          ],
          cache,
        }),
      ],
    });

    const executeQuery = async () => {
      const { schema, execute, parse, contextFactory } = getEnveloped({
        userId: 'MYUSER',
      });
      return execute({
        schema,
        document: parse(/* GraphQL */ `
          query TestQuery {
            foo
            bar
          }
        `),
        contextValue: await contextFactory(),
      });
    };

    expect(await executeQuery()).toEqual({ data: { foo: 'FOO', bar: 'BAR' } });
    const result = await executeQuery();
    expect(result.errors?.[0]?.message).toBe('Rate limit of "Query.foo" exceeded');
    expect(result.data).toBeUndefined();
    expect(foo).toHaveBeenCalledTimes(1);
    expect(bar).toHaveBeenCalledTimes(1);
  });

  describe('Mesh identifiers and directive compatibility', () => {
    describe.each(['config', 'directive'] as const)('%s', mode => {
      it.each([
        {
          name: 'GraphQL execution',
          enginePlugin: useEngine(graphql),
          error: 'Unknown operation named "Missing".',
        },
        {
          name: 'normalized execution',
          enginePlugin: graphQLEnginePlugin,
          error: 'Must provide an operation.',
        },
      ])(
        'preserves unknown operation errors from $name without charging a bucket',
        async ({ enginePlugin, error }) => {
          using cache = new InMemoryLRUCache();
          const execute = createQuery({ cache, mode, enginePlugin });
          const query = 'query Limited { foo }';
          const result = await execute({}, {}, query, 'Missing').catch(error => ({
            errors: [error],
          }));
          expect(result.errors?.[0]?.message).toBe(error);
          expect(await cache.getKeysByPrefix('rate-limit:')).toHaveLength(0);
          expect(await execute({}, {}, query, 'Limited')).toEqual({ data: { foo: 'bar' } });
        },
      );

      it.each([
        { name: 'Mesh and legacy context', identifier: '{$context.tenant}:{context.tenant}' },
        { name: 'Mesh and legacy args', identifier: '{$args.id}:{args.id}' },
        { name: 'legacy context plus args', identifier: '{context.tenant}:{args.id}' },
        {
          name: 'request header with fallback',
          identifier: '{$request.headers["x-tenant"]->first ?? $context.tenant ?? "anonymous"}',
        },
        {
          name: 'Mesh and legacy env',
          identifier: '{$env.MESH_RATE_LIMIT_TEST_BUCKET}:{env.MESH_RATE_LIMIT_TEST_BUCKET}',
        },
      ])('uses the full $name identifier as the bucket', async ({ identifier }) => {
        using cache = new InMemoryLRUCache();
        jest.replaceProperty(process, 'env', {
          ...process.env,
          MESH_RATE_LIMIT_TEST_BUCKET: 'tenant-a',
        });
        const execute = createQuery({ cache, mode, identifier, message: 'Limited {$args.id}' });
        expect(await execute(contextFor('tenant-a', 'Bearer first'), { id: 'a' })).toEqual({
          data: { foo: 'bar' },
        });
        const firstKeys = await cache.getKeysByPrefix('rate-limit:');
        expect(firstKeys).toHaveLength(1);
        const limited = await execute(contextFor('tenant-a', 'Bearer rotated'), { id: 'a' });
        expect(limited.errors?.[0]?.message).toBe('Limited a');
        expect(limited.errors?.[0]?.path).toEqual(['foo']);
        expect(await cache.getKeysByPrefix('rate-limit:')).toEqual(firstKeys);

        process.env.MESH_RATE_LIMIT_TEST_BUCKET = 'tenant-b';
        expect(await execute(contextFor('tenant-b', 'Bearer rotated'), { id: 'b' })).toEqual({
          data: { foo: 'bar' },
        });
        const fallback = await execute(contextFor('tenant-b', 'Bearer third', false), { id: 'b' });
        expect(fallback.errors?.[0]?.message).toBe('Limited b');
        expect(await cache.getKeysByPrefix('rate-limit:')).toHaveLength(2);
      });

      it('uses the anonymous request header fallback as a shared bucket', async () => {
        using cache = new InMemoryLRUCache();
        const execute = createQuery({
          cache,
          mode,
          identifier: '{$request.headers["x-tenant"]->first ?? "anonymous"}',
          message: 'Limited anonymous',
        });
        expect(await execute(contextFor('a', 'Bearer first', false))).toEqual({
          data: { foo: 'bar' },
        });
        expect((await execute(contextFor('b', 'Bearer second', false))).errors?.[0]?.message).toBe(
          'Limited anonymous',
        );
        expect(await cache.getKeysByPrefix('rate-limit:')).toHaveLength(1);
      });
    });

    it('matches wildcard config without limiting unrelated fields', async () => {
      using cache = new InMemoryLRUCache();
      const execute = createQuery({
        cache,
        mode: 'config',
        type: 'Q*',
        field: 'f*',
        identifier: '{$context.tenant}',
      });
      const context = contextFor('tenant', 'Bearer secret');
      expect(await execute(context, {}, '{ foo bar }')).toEqual({
        data: { foo: 'bar', bar: 'baz' },
      });
      const limited = await execute(context, {}, '{ foo bar }');
      expect(limited.data?.foo).toBeFalsy();
      expect(limited.errors?.[0]?.path).toEqual(['foo']);
      expect(limited.errors?.[0]?.message).toContain('exceeded');
      expect(await execute(context, {}, '{ bar }')).toEqual({ data: { bar: 'baz' } });
    });
  });
});
