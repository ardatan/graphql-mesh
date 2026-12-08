/* eslint-disable import/no-extraneous-dependencies */
import { parse, validate } from 'graphql';
import { envelop, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';
import { contextFor, createQuery, directiveSDL, graphQLEnginePlugin } from './helpers.js';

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

  it('does not deduplicate different argument costs sharing a bucket and response path', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: `
        ${directiveSDL}
        type Query { node: Node }
        union Node = Decoy | Target
        type Decoy { common: Common }
        type Target { common: Common }
        type Common {
          foo(ids: [ID!]!): String
            @rateLimit(max: 4, window: "1m", identifier: "shared", arrayLengthField: "ids")
        }
      `,
      resolvers: {
        Query: { node: () => ({ __typename: 'Target', common: {} }) },
        Common: { foo: () => 'bar' },
      },
    });
    const getEnveloped = envelop({
      plugins: [graphQLEnginePlugin, useSchema(schema), useMeshRateLimit({ cache })],
    });
    const run = async (query: string) => {
      const document = parse(query);
      expect(validate(schema, document)).toEqual([]);
      const { execute, contextFactory } = getEnveloped({});
      return execute({ schema, document, contextValue: await contextFactory() });
    };
    expect(
      await run(`{
      node {
        ... on Decoy { common { foo(ids: ["decoy"]) } }
        ... on Target { common { foo(ids: ["a", "b", "c"]) } }
      }
    }`),
    ).toEqual({ data: { node: { common: { foo: 'bar' } } } });
    const limited = await run(`{
      node { ... on Target { common { foo(ids: ["a", "b", "c"]) } } }
    }`);
    expect(limited.errors?.[0]?.message).toBe('Rate limit of "Common.foo" exceeded');
    expect(limited.errors?.[0]?.path).toEqual(['node', 'common', 'foo']);
  });
});
