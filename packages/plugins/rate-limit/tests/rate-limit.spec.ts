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
});
