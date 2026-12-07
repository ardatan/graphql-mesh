/* eslint-disable import/no-extraneous-dependencies, import/no-nodejs-modules */
import { setTimeout } from 'timers/promises';
import { parse, specifiedRules, validate } from 'graphql';
import { envelop, useEngine, useSchema } from '@envelop/core';
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit from '../src/index.js';

describe('Rate Limit Plugin', () => {
  const graphQLEnginePlugin = useEngine({
    parse,
    validate,
    execute: normalizedExecutor,
    subscribe: normalizedExecutor,
    specifiedRules,
  });

  it('should throw an error if the rate limit is exceeded', async () => {
    using cache = new InMemoryLRUCache();
    let numberOfCalls = 0;
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          foo: String
        }
      `,
      resolvers: {
        Query: {
          foo: () => {
            numberOfCalls++;
            return 'bar';
          },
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
              max: 5,
              ttl: 5000,
              identifier: '{context.userId}',
            },
          ],
          cache,
        }),
      ],
    });
    const query = /* GraphQL */ `
      {
        foo
      }
    `;
    const executeQuery = async () => {
      const { schema, execute, parse, contextFactory } = getEnveloped({
        userId: '1',
      });
      return execute({
        schema,
        document: parse(query),
        contextValue: await contextFactory(),
      });
    };
    for (let i = 0; i < 5; i++) {
      const result = await executeQuery();

      expect(result).toEqual({
        data: {
          foo: 'bar',
        },
      });
    }
    const result = await executeQuery();

    // Resolver shouldn't be called
    expect(numberOfCalls).toBe(5);
    expect(result.data?.foo).toBeFalsy();
    const firstError = result.errors?.[0];
    expect(firstError.message).toBe('Rate limit of "Query.foo" exceeded');
    expect(firstError.path).toEqual(['foo']);
  });
  it('should reset tokens when the ttl is expired', async () => {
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
              max: 5,
              ttl: 1000,
              identifier: '{context.userId}',
            },
          ],
          cache,
        }),
      ],
    });
    const query = /* GraphQL */ `
      {
        foo
      }
    `;
    const executeQuery = async () => {
      const { schema, execute, parse, contextFactory } = getEnveloped({
        userId: '1',
      });
      return execute({
        schema,
        document: parse(query),
        contextValue: await contextFactory(),
      });
    };
    for (let i = 0; i < 5; i++) {
      const result = await executeQuery();

      expect(result).toEqual({
        data: {
          foo: 'bar',
        },
      });
    }
    await setTimeout(1000);
    const result = await executeQuery();

    expect(result.errors?.length).toBeFalsy();
    expect(result.data?.foo).toBe('bar');
  });
  it('should provide different tokens for different identifiers', async () => {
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
              ttl: 1000,
              identifier: '{context.userId}',
            },
          ],
          cache,
        }),
      ],
    });
    const query = /* GraphQL */ `
      {
        foo
      }
    `;

    for (let i = 0; i < 2; i++) {
      const executeQuery = async () => {
        const { schema, execute, parse, contextFactory } = getEnveloped({
          userId: `User${i}`,
        });
        return execute({
          schema,
          document: parse(query),
          contextValue: await contextFactory(),
        });
      };
      const resultSuccessful = await executeQuery();

      expect(resultSuccessful).toEqual({
        data: {
          foo: 'bar',
        },
      });

      const { schema, execute, parse, contextFactory } = getEnveloped({
        userId: `User${i}`,
      });

      const resultFails = await execute({
        schema,
        document: parse(query),
        contextValue: await contextFactory(),
      });

      expect(resultFails.data?.foo).toBeFalsy();
      const firstError = resultFails.errors?.[0];
      expect(firstError.message).toBe('Rate limit of "Query.foo" exceeded');
      expect(firstError.path).toEqual(['foo']);
    }

    expect.assertions(8);
  });
  it('should return other fields even if one of them has fails', async () => {
    using cache = new InMemoryLRUCache();
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          foo: String
          bar: String
        }
      `,
      resolvers: {
        Query: {
          foo: () => 'FOO',
          bar: () => 'BAR',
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

    await executeQuery();
    const result = await executeQuery();
    expect(result.errors?.[0]?.message).toBe('Rate limit of "Query.foo" exceeded');
  });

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

  describe('Mesh identifiers and directive compatibility', () => {
    const directiveSDL = /* GraphQL */ `
      directive @rateLimit(
        max: Int
        window: String
        message: String
        identifier: String
        identityArgs: [String]
        arrayLengthField: String
      ) on FIELD_DEFINITION
    `;

    function createQuery({
      cache,
      mode,
      identifier,
      message,
      identityArgs,
      type = 'Query',
      field = 'foo',
    }: {
      cache: InMemoryLRUCache;
      mode: 'config' | 'directive';
      identifier?: string;
      message?: string;
      identityArgs?: string[];
      type?: string;
      field?: string;
    }) {
      const directiveOptions = Object.entries({ identifier, message, identityArgs })
        .filter(([, value]) => value !== undefined)
        .map(([name, value]) => `${name}: ${JSON.stringify(value)}`)
        .join(', ');
      const schema = makeExecutableSchema({
        typeDefs: `
          ${directiveSDL}
          type Query {
            foo(id: ID, identifier: String): String ${
              mode === 'directive' ? `@rateLimit(max: 1, window: "1m", ${directiveOptions})` : ''
            }
            bar: String
          }
        `,
        resolvers: { Query: { foo: () => 'bar', bar: () => 'baz' } },
      });
      const getEnveloped = envelop({
        plugins: [
          graphQLEnginePlugin,
          useSchema(schema),
          useMeshRateLimit({
            cache,
            config:
              mode === 'config' ? [{ type, field, max: 1, ttl: 60_000, identifier, message }] : [],
          }),
        ],
      });
      return async (
        context: Record<string, unknown> = {},
        variableValues: { id?: string; identifier?: string } = {},
        query = 'query ($id: ID, $identifier: String) { foo(id: $id, identifier: $identifier) }',
      ) => {
        const { schema, execute, parse, contextFactory } = getEnveloped(context);
        return execute({
          schema,
          document: parse(query),
          variableValues,
          contextValue: await contextFactory(),
        });
      };
    }

    function contextFor(tenant: string, authorization: string, includeTenantHeader = true) {
      return {
        tenant,
        headers: { authorization },
        request: new Request('http://localhost/graphql', {
          headers: {
            authorization,
            ...(includeTenantHeader ? { 'x-tenant': tenant } : {}),
          },
        }),
      };
    }

    describe.each(['config', 'directive'] as const)('%s', mode => {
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

      it.each([
        {
          name: 'real identifier argument',
          args: { identifier: 'public-selection' },
          value: 'public-selection',
        },
        { name: 'absent identifier argument', args: {}, value: 'absent' },
      ])('keeps the $name intact in messages without bucket aliases', async ({ args, value }) => {
        using cache = new InMemoryLRUCache();
        const execute = createQuery({
          cache,
          mode,
          identifier: '{$request.headers.authorization->first}',
          message:
            '{$args.identifier ?? "absent"}:{args.identifier}:{$id ?? "hidden"}:{$identifier ?? "hidden"}:{id}:{identifier}',
        });
        const context = contextFor('tenant', 'Bearer resolved-secret-key');
        expect(await execute(context, args)).toEqual({ data: { foo: 'bar' } });
        const limited = await execute(context, args);
        expect(limited.errors?.[0]?.message).toBe(
          `${value}:${args.identifier ?? ''}:hidden:hidden::`,
        );
        expect(JSON.stringify(limited)).not.toContain('resolved-secret-key');
      });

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

      it.each([
        { name: 'context.headers default identity', fetch: false, identifier: undefined },
        { name: 'Fetch request default identity', fetch: true, identifier: undefined },
        {
          name: 'context.headers explicit identity',
          fetch: false,
          identifier: '{$request.headers.authorization->first}',
        },
        {
          name: 'Fetch request explicit identity',
          fetch: true,
          identifier: '{$request.headers.authorization->first}',
        },
      ])('separates clients and hides credentials for $name', async ({ fetch, identifier }) => {
        using cache = new InMemoryLRUCache();
        const execute = createQuery({ cache, mode, identifier });
        for (const credential of ['Bearer secret-client-a', 'Bearer secret-client-b']) {
          const context = fetch
            ? {
                request: new Request('http://localhost/graphql', {
                  headers: { authorization: credential },
                }),
              }
            : { headers: { authorization: credential } };
          expect(await execute(context)).toEqual({ data: { foo: 'bar' } });
          const limited = await execute(context);
          expect(limited.errors?.[0]?.message).toContain('foo');
          expect(JSON.stringify(limited)).not.toContain(credential);
        }
        const keys = await cache.getKeysByPrefix('rate-limit:');
        expect(keys).toHaveLength(2);
        const entries = await Promise.all(keys.map(async key => [key, await cache.get(key)]));
        expect(JSON.stringify(entries)).not.toMatch(/Bearer|secret-client-/);
      });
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
