/* eslint-disable import/no-extraneous-dependencies */
import { parse } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { contextFor, createQuery, graphQLEnginePlugin } from './helpers.js';

describe('Rate Limit Plugin', () => {
  describe('Mesh identifiers and directive compatibility', () => {
    describe.each(['config', 'directive'] as const)('%s', mode => {
      it.each(['', '{$context.empty}'])(
        'interpolates messages and enforces an empty identifier %j',
        async identifier => {
          using cache = new InMemoryLRUCache();
          const execute = createQuery({
            cache,
            mode,
            identifier,
            message: 'Limited {$args.id} for {$context.tenant}',
          });
          expect(
            await execute({ ...contextFor('tenant', 'Bearer first'), empty: '' }, { id: 'a' }),
          ).toEqual({ data: { foo: 'bar' } });
          const limited = await execute(
            { ...contextFor('tenant', 'Bearer rotated'), empty: '' },
            { id: 'a' },
          );
          expect(limited.errors?.[0]?.message).toBe('Limited a for tenant');
          expect(await cache.getKeysByPrefix('rate-limit:')).toHaveLength(1);
        },
      );
    });

    it.each([undefined, '{$context.tenant}'])(
      'preserves real identifier and id identityArgs with directive identifier %j',
      async identifier => {
        using cache = new InMemoryLRUCache();
        const execute = createQuery({
          cache,
          mode: 'directive',
          identifier,
          identityArgs: ['identifier', 'id'],
          message: 'Limited {$args.identifier}:{$args.id}',
        });
        const context = contextFor('tenant', 'Bearer first');
        const argumentSets = [
          { identifier: 'public-a', id: 'a' },
          { identifier: 'public-b', id: 'a' },
          { identifier: 'public-b', id: 'b' },
        ];
        for (const [index, args] of argumentSets.entries()) {
          if (identifier === undefined || index === 0) {
            expect(await execute(context, args)).toEqual({ data: { foo: 'bar' } });
          }
          const limited = await execute(context, args);
          expect(limited.errors?.[0]?.message).toBe(`Limited ${args.identifier}:${args.id}`);
        }
        expect(await cache.getKeysByPrefix('rate-limit:')).toHaveLength(
          identifier === undefined ? 3 : 1,
        );
      },
    );
  });

  it('only limits the selected operation and preserves message execution metadata', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        directive @rateLimit(max: Int, window: String, message: String) on FIELD_DEFINITION
        type Query {
          foo: String
            @rateLimit(
              max: 1
              window: "1m"
              message: "{type.name}.{field.name}:{root.label}:{$args.identifier ?? 'absent'}"
            )
          bar: String
        }
      `,
      resolvers: { Query: { foo: () => 'bar', bar: () => 'baz' } },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache })],
    });
    const document = parse(/* GraphQL */ `
      query Limited {
        aliased: foo
      }
      query Unrelated {
        bar
      }
    `);
    const executeOperation = async (operationName: string) => {
      const { schema, execute, contextFactory } = getEnveloped({});
      return execute({
        schema,
        document,
        operationName,
        rootValue: { label: 'catalog' },
        contextValue: await contextFactory(),
      });
    };
    expect(await executeOperation('Unrelated')).toEqual({ data: { bar: 'baz' } });
    expect(await cache.getKeysByPrefix('rate-limit:')).toHaveLength(0);
    expect(await executeOperation('Limited')).toEqual({ data: { aliased: 'bar' } });
    const limited = await executeOperation('Limited');
    expect(limited.errors?.[0]?.message).toBe('Query.foo:catalog:absent');
    expect(limited.errors?.[0]?.path).toEqual(['aliased']);
    expect(await executeOperation('Unrelated')).toEqual({ data: { bar: 'baz' } });
  });
});
