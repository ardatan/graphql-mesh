import { types } from 'util';
import { GraphQLScalarType, parse, type GraphQLSchema } from 'graphql';
import { batchDelegateToSchema, createBatchDelegateFn } from '@graphql-tools/batch-delegate';
import { normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { stitchSchemas } from '../../src/index.js';
import { collectIncremental, createHoldGate, mergeIncrementalResults } from './helpers.js';

async function merged(schema: GraphQLSchema, source: string) {
  const result = await normalizedExecutor({
    schema,
    document: parse(source),
  });
  const { values } = await collectIncremental(result);
  return mergeIncrementalResults(values);
}

describe('review regressions for forwarded defer and batch loads', () => {
  it('keeps every selection when the same batched field is selected twice', async () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          users(ids: [ID!]!): [User!]!
        }
        type User {
          id: ID!
          name: String
        }
      `,
      resolvers: {
        Query: {
          users: (_root, { ids }) => ids.map((id: string) => ({ id, name: 'Alice' })),
        },
      },
    });
    const gatewaySchema = stitchSchemas({
      subschemas: [{ schema }],
      typeDefs: /* GraphQL */ `
        extend type Query {
          user: User
        }
      `,
      resolvers: {
        Query: {
          user: (_root, _args, context, info) =>
            batchDelegateToSchema({
              schema,
              context,
              info,
              key: '1',
              fieldName: 'users',
              argsFromKeys: ids => ({ ids }),
            }),
        },
      },
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse('{ user { id } user { name } }'),
    });
    expect(result).toEqual({ data: { user: { id: '1', name: 'Alice' } } });
  });

  it('relocates a rejected batch load to the caller alias', async () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          users(ids: [ID!]!): [User!]!
        }
        type User {
          name: String!
        }
      `,
      resolvers: {
        Query: {
          users: () => [
            {
              name: () => {
                throw new Error('missing');
              },
            },
          ],
        },
      },
    });
    const loadUser = createBatchDelegateFn({
      schema,
      fieldName: 'users',
      argsFromKeys: ids => ({ ids }),
    });
    const gatewaySchema = stitchSchemas({
      subschemas: [{ schema }],
      typeDefs: /* GraphQL */ `
        extend type Query {
          user: User
        }
      `,
      resolvers: {
        Query: {
          user: (_root, _args, context, info) => loadUser({ schema, key: '1', context, info }),
        },
      },
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse('{ aliased: user { name } }'),
    });
    expect(
      (result as { errors?: Array<{ path?: ReadonlyArray<string | number> }> }).errors?.[0]?.path,
    ).toEqual(['aliased', 'name']);
  });

  it('keeps a streamed item error from a local schema', async () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          box: Box
        }
        type Box {
          id: ID!
          nums: [Int]
        }
      `,
      resolvers: {
        Query: {
          box: () => ({
            id: '1',
            nums: [10, new Error('bad item'), 30],
          }),
        },
      },
    });
    const gatewaySchema = stitchSchemas({ subschemas: [{ schema }] });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse('{ box { id ... @defer { nums @stream(initialCount: 1) } } }'),
    });
    const values = [];
    if (result != null && typeof result === 'object' && Symbol.asyncIterator in result) {
      for await (const value of result as AsyncIterable<any>) {
        values.push(value);
      }
    } else {
      values.push(result);
    }
    const errors = values.flatMap(value => [
      ...(value.errors ?? []),
      ...(value.incremental ?? []).flatMap((patch: any) => patch.errors ?? []),
    ]);
    expect(errors.some((error: { message: string }) => error.message.includes('bad item'))).toBe(
      true,
    );
    expect(
      errors.find((error: { message: string }) => error.message.includes('bad item'))?.path,
    ).toEqual(['box', 'nums', 1]);
  });

  it('converts streamed scalar items before the gateway completes them', async () => {
    const DateScalar = new GraphQLScalarType({
      name: 'Date',
      serialize(value) {
        if (!(value instanceof Date)) {
          throw new TypeError('expected Date');
        }
        return value.toISOString();
      },
      parseValue(value) {
        return new Date(String(value));
      },
    });
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        scalar Date
        type Query {
          box: Box
        }
        type Box {
          id: ID!
          dates: [Date!]
        }
      `,
      resolvers: {
        Date: DateScalar,
        Query: {
          box: () => ({
            id: '1',
            dates: [new Date('2020-01-01T00:00:00.000Z'), new Date('2020-01-02T00:00:00.000Z')],
          }),
        },
      },
    });
    const gatewaySchema = stitchSchemas({ subschemas: [{ schema }] });
    const result = await merged(
      gatewaySchema,
      '{ box { id ... @defer { dates @stream(initialCount: 1) } } }',
    );
    expect(result).toEqual({
      data: {
        box: {
          id: '1',
          dates: ['2020-01-01T00:00:00.000Z', '2020-01-02T00:00:00.000Z'],
        },
      },
    });
  });

  it('returns the first payload of batched local deferred requests before the deferred field', async () => {
    const gate = createHoldGate();
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          user: User
        }
        type User {
          id: ID!
          slow: String
        }
      `,
      resolvers: {
        Query: {
          user: () => ({ id: '1' }),
        },
        User: {
          slow: async () => {
            await gate.hold;
            return 'done';
          },
        },
      },
    });
    const gatewaySchema = stitchSchemas({
      subschemas: [{ schema, batch: true }],
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse('{ a: user { id ... @defer { slow } } b: user { id ... @defer { slow } } }'),
    });
    let timerFired = false;
    const timer = setTimeout(() => {
      timerFired = true;
      gate.release();
    }, 2000);
    const { values } = await collectIncremental(result, () => {
      expect(timerFired).toBe(false);
      gate.release();
    });
    clearTimeout(timer);
    expect(values[0]).toMatchObject({
      data: { a: { id: '1' }, b: { id: '1' } },
      hasNext: true,
    });
    expect(mergeIncrementalResults(values)).toEqual({
      data: { a: { id: '1', slow: 'done' }, b: { id: '1', slow: 'done' } },
    });
  });

  it('streams a nested list loaded by a batched subschema', async () => {
    const query = '{ posts { id author { id tags @stream(initialCount: 1) } } }';
    for (const defer of [undefined, true] as const) {
      let batches = 0;
      let batchedIds: string[] = [];
      const users = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            users(ids: [ID!]!): [User]!
          }
          type User {
            id: ID!
            tags: [String]
          }
        `,
        resolvers: {
          Query: {
            users: (_root, { ids }) => {
              batches++;
              batchedIds = [...ids];
              return ids.map((id: string) => ({ id, tags: ['a', 'b', 'c'] }));
            },
          },
        },
      });
      const usersConfig = defer ? { schema: users, defer: true as const } : { schema: users };
      const posts = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            posts: [Post!]!
          }
          type Post {
            id: ID!
            authorId: ID!
            author: User
          }
          type User {
            id: ID!
            tags: [String]
          }
        `,
        resolvers: {
          Query: {
            posts: () => [
              { id: 'p1', authorId: 'u1' },
              { id: 'p2', authorId: 'u2' },
            ],
          },
          Post: {
            author: (post, _args, context, info) =>
              batchDelegateToSchema({
                schema: usersConfig,
                context,
                info,
                key: post.authorId,
                fieldName: 'users',
                argsFromKeys: ids => ({ ids }),
              }),
          },
        },
      });
      const gatewaySchema = stitchSchemas({
        subschemas: [{ schema: posts }, usersConfig],
      });
      batches = 0;
      await expect(merged(gatewaySchema, query)).resolves.toEqual({
        data: {
          posts: [
            { id: 'p1', author: { id: 'u1', tags: ['a', 'b', 'c'] } },
            { id: 'p2', author: { id: 'u2', tags: ['a', 'b', 'c'] } },
          ],
        },
      });
      expect(batches).toBe(1);
      expect(batchedIds).toEqual(['u1', 'u2']);
    }
  });

  it('keeps deferred fields after a batched field error', async () => {
    const users = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          users(ids: [ID!]!): [User]!
        }
        type User {
          id: ID!
          bad: String
          slow: String
          name: String
        }
      `,
      resolvers: {
        Query: {
          users: (_root, { ids }) => ids.map((id: string) => ({ id, name: 'Ann' })),
        },
        User: {
          bad: () => {
            throw new Error('bad');
          },
          slow: async () => 'later',
        },
      },
    });
    const posts = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          posts: [Post!]!
        }
        type Post {
          id: ID!
          authorId: ID!
          author: User
        }
        type User {
          id: ID!
          bad: String
          slow: String
          name: String
        }
      `,
      resolvers: {
        Query: {
          posts: () => [{ id: 'p1', authorId: 'u1' }],
        },
        Post: {
          author: (post, _args, context, info) =>
            batchDelegateToSchema({
              schema: { schema: users },
              context,
              info,
              key: post.authorId,
              fieldName: 'users',
              argsFromKeys: ids => ({ ids }),
            }),
        },
      },
    });
    const gatewaySchema = stitchSchemas({
      subschemas: [{ schema: posts }, { schema: users, defer: true }],
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse('{ posts { id author { id bad ... @defer { slow name } } } }'),
    });
    const values: any[] = [];
    for await (const value of result as AsyncIterable<any>) {
      values.push(value);
    }
    const mergedResult = mergeIncrementalResults(values);
    expect(mergedResult.data).toEqual({
      posts: [{ id: 'p1', author: { id: 'u1', bad: null, slow: 'later', name: 'Ann' } }],
    });
    expect(mergedResult.errors?.map(error => error.path)).toEqual([['posts', 0, 'author', 'bad']]);
  });

  it('reports a field error inside a streamed object item', async () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          box: Box
        }
        type Box {
          id: ID!
          parts: [Part]
        }
        type Part {
          id: ID!
          label: String
        }
      `,
      resolvers: {
        Query: {
          box: () => ({ id: '1', parts: [{ id: 'a' }, { id: 'b' }] }),
        },
        Part: {
          label: part => {
            if (part.id === 'b') {
              throw new Error('bad label');
            }
            return 'ok';
          },
        },
      },
    });
    const gatewaySchema = stitchSchemas({ subschemas: [{ schema }] });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse('{ box { id ... @defer { parts @stream(initialCount: 1) { id label } } } }'),
    });
    const values: any[] = [];
    for await (const value of result as AsyncIterable<any>) {
      values.push(value);
    }
    const mergedResult = mergeIncrementalResults(values);
    expect(mergedResult.data).toEqual({
      box: {
        id: '1',
        parts: [
          { id: 'a', label: 'ok' },
          { id: 'b', label: null },
        ],
      },
    });
    expect(mergedResult.errors?.map(error => error.path)).toEqual([['box', 'parts', 1, 'label']]);
  });

  it.each(['constructor', 'prototype'])(
    'keeps a streamed item error on the %s field',
    async fieldName => {
      const schema = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            box: Box
          }
          type Box {
            id: ID!
            parts: [Part]
          }
          type Part {
            id: ID!
            ${fieldName}: String
          }
        `,
        resolvers: {
          Query: {
            box: () => ({ id: '1', parts: [{ id: 'a' }, { id: 'b' }] }),
          },
          Part: {
            [fieldName]: (part: { id: string }) => {
              if (part.id === 'b') {
                throw new Error('bad label');
              }
              return 'ok';
            },
          },
        },
      });
      const gatewaySchema = stitchSchemas({ subschemas: [{ schema }] });
      const result = await normalizedExecutor({
        schema: gatewaySchema,
        document: parse(
          `{ box { id ... @defer { parts @stream(initialCount: 1) { id ${fieldName} } } } }`,
        ),
      });
      const values: any[] = [];
      for await (const value of result as AsyncIterable<any>) {
        values.push(value);
      }
      const mergedResult = mergeIncrementalResults(values);
      expect(mergedResult.data).toEqual({
        box: {
          id: '1',
          parts: [
            { id: 'a', [fieldName]: 'ok' },
            { id: 'b', [fieldName]: null },
          ],
        },
      });
      expect(mergedResult.errors?.map(error => error.path)).toEqual([
        ['box', 'parts', 1, fieldName],
      ]);
    },
  );

  it('reports a streamed item error on the caller alias', async () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          box: Box
        }
        type Box {
          id: ID!
          nums: [Int]
        }
      `,
      resolvers: {
        Query: {
          box: () => ({ id: '1', nums: [10, new Error('bad item'), 30] }),
        },
      },
    });
    const gatewaySchema = stitchSchemas({ subschemas: [{ schema }] });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse('{ alias: box { id ... @defer { nums @stream(initialCount: 1) } } }'),
    });
    const values: any[] = [];
    for await (const value of result as AsyncIterable<any>) {
      values.push(value);
    }
    const errors = values.flatMap(value =>
      (value.incremental ?? []).flatMap((part: any) => part.errors ?? []),
    );
    expect(errors.map((error: any) => error.path)).toEqual([['alias', 'nums', 1]]);
  });

  it('batches callers that share an explicit selection set', async () => {
    let requests = 0;
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          users(ids: [ID!]!): [User!]!
        }
        type User {
          id: ID!
          name: String
        }
      `,
      resolvers: {
        Query: {
          users: (_root, { ids }) => {
            requests++;
            return ids.map((id: string) => ({ id, name: 'Alice' }));
          },
        },
      },
    });
    const selectionSet = parse('{ users { id name } }').definitions[0];
    const usersSelection =
      selectionSet && 'selectionSet' in selectionSet
        ? selectionSet.selectionSet.selections[0]
        : undefined;
    const shared =
      usersSelection && 'selectionSet' in usersSelection ? usersSelection.selectionSet : undefined;
    const usersSubschema = { schema };
    const gatewaySchema = stitchSchemas({
      subschemas: [{ schema }],
      typeDefs: /* GraphQL */ `
        extend type Query {
          a: User
          b: User
        }
      `,
      resolvers: {
        Query: {
          a: (_root, _args, context, info) =>
            batchDelegateToSchema({
              schema: usersSubschema,
              context,
              info,
              key: '1',
              fieldName: 'users',
              argsFromKeys: ids => ({ ids }),
              selectionSet: shared,
            }),
          b: (_root, _args, context, info) =>
            batchDelegateToSchema({
              schema: usersSubschema,
              context,
              info,
              key: '2',
              fieldName: 'users',
              argsFromKeys: ids => ({ ids }),
              selectionSet: shared,
            }),
        },
      },
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse('{ a { id } b { name } }'),
    });
    expect(result).toEqual({ data: { a: { id: '1' }, b: { name: 'Alice' } } });
    expect(requests).toBe(1);
  });

  it('keeps streamed tags when a batched field fails', async () => {
    const users = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          users(ids: [ID!]!): [User]!
        }
        type User {
          id: ID!
          bad: String
          tags: [String]
        }
      `,
      resolvers: {
        Query: {
          users: (_root, { ids }) => ids.map((id: string) => ({ id, tags: ['a', 'b', 'c'] })),
        },
        User: {
          bad: () => {
            throw new Error('bad');
          },
        },
      },
    });
    const usersConfig = { schema: users };
    const posts = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          posts: [Post!]!
        }
        type Post {
          id: ID!
          authorId: ID!
          author: User
        }
        type User {
          id: ID!
          bad: String
          tags: [String]
        }
      `,
      resolvers: {
        Query: { posts: () => [{ id: 'p1', authorId: 'u1' }] },
        Post: {
          author: (post, _args, context, info) =>
            batchDelegateToSchema({
              schema: usersConfig,
              context,
              info,
              key: post.authorId,
              fieldName: 'users',
              argsFromKeys: ids => ({ ids }),
            }),
        },
      },
    });
    const gatewaySchema = stitchSchemas({ subschemas: [{ schema: posts }, usersConfig] });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse('{ posts { author { id bad tags @stream(initialCount: 1) } } }'),
    });
    const values: any[] = [];
    for await (const value of result as AsyncIterable<any>) {
      values.push(value);
    }
    const mergedResult = mergeIncrementalResults(values);
    expect(mergedResult.data).toEqual({
      posts: [{ author: { id: 'u1', bad: null, tags: ['a', 'b', 'c'] } }],
    });
    expect(mergedResult.errors?.map(error => error.path)).toEqual([['posts', 0, 'author', 'bad']]);
  });

  it('relocates a deferred batched field error to each caller', async () => {
    const users = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          users(ids: [ID!]!): [User]!
        }
        type User {
          id: ID!
          bad: String
        }
      `,
      resolvers: {
        Query: { users: (_root, { ids }) => ids.map((id: string) => ({ id })) },
        User: {
          bad: () => {
            throw new Error('bad');
          },
        },
      },
    });
    const config = { schema: users };
    const batched = createBatchDelegateFn({
      schema: config,
      fieldName: 'users',
      argsFromKeys: ids => ({ ids }),
    });
    const gatewaySchema = stitchSchemas({
      subschemas: [config],
      typeDefs: /* GraphQL */ `
        extend type Query {
          a: User
          b: User
        }
      `,
      resolvers: {
        Query: {
          a: (_root, _args, context, info) =>
            batchDelegateToSchema({
              schema: config,
              context,
              info,
              key: 'u1',
              fieldName: 'users',
              argsFromKeys: ids => ({ ids }),
            }),
          b: (_root, _args, context, info) => batched({ schema: config, key: 'u1', context, info }),
        },
      },
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse('{ a { id ... @defer { bad } } b { id ... @defer { bad } } }'),
    });
    const values: any[] = [];
    for await (const value of result as AsyncIterable<any>) {
      values.push(value);
    }
    expect(mergeIncrementalResults(values).errors?.map(error => error.path)).toEqual([
      ['a', 'bad'],
      ['b', 'bad'],
    ]);
  });

  it('keeps a batched list and array scalar while a deferred patch stays open', async () => {
    const gate = createHoldGate();
    const Pair = new GraphQLScalarType({
      name: 'Pair',
      serialize: value => value,
    });
    const users = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        scalar Pair
        type Query {
          users(ids: [ID!]!): [User]!
        }
        type User {
          id: ID!
          tags: [String]
          pair: Pair
          slow: String
        }
      `,
      resolvers: {
        Pair,
        Query: {
          users: (_root, { ids }) =>
            ids.map((id: string) => ({ id, tags: ['a', 'b'], pair: ['x', 'y'] })),
        },
        User: {
          slow: async () => {
            await gate.hold;
            return 'later';
          },
        },
      },
    });
    const posts = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        scalar Pair
        type Query {
          posts: [Post!]!
        }
        type Post {
          id: ID!
          authorId: ID!
          author: User
        }
        type User {
          id: ID!
          tags: [String]
          pair: Pair
          slow: String
        }
      `,
      resolvers: {
        Pair,
        Query: { posts: () => [{ id: 'p1', authorId: 'u1' }] },
        Post: {
          author: (post, _args, context, info) =>
            batchDelegateToSchema({
              schema: { schema: users, defer: true },
              context,
              info,
              key: post.authorId,
              fieldName: 'users',
              argsFromKeys: ids => ({ ids }),
            }),
        },
      },
    });
    const gatewaySchema = stitchSchemas({
      subschemas: [{ schema: posts }, { schema: users, defer: true }],
    });
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse('{ posts { author { id tags pair ... @defer { slow } } } }'),
    });
    const iterator = (result as AsyncIterable<any>)[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.value.data).toEqual({
      posts: [{ author: { id: 'u1', tags: ['a', 'b'], pair: ['x', 'y'] } }],
    });
    expect(first.value.hasNext).toBe(true);
    gate.release();
    const second = await iterator.next();
    expect(second.value.incremental?.[0]?.data).toEqual({ slow: 'later' });
  });

  it('delivers a deferred batched field before a slower deferred field', async () => {
    const users = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          users(ids: [ID!]!): [User]!
        }
        type User {
          id: ID!
          fast: String
          slow: String
        }
      `,
      resolvers: {
        Query: { users: (_root, { ids }) => ids.map((id: string) => ({ id })) },
        User: {
          fast: async () => {
            await new Promise(resolve => setTimeout(resolve, 15));
            return 'fast';
          },
          slow: async () => {
            await new Promise(resolve => setTimeout(resolve, 100));
            return 'slow';
          },
        },
      },
    });
    let fastParentIsProxy: boolean | undefined;
    const posts = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          posts: [Post!]!
        }
        type Post {
          id: ID!
          authorId: ID!
          author: User
        }
        type User {
          id: ID!
          fast: String
          slow: String
        }
      `,
      resolvers: {
        Query: { posts: () => [{ id: 'p1', authorId: 'u1' }] },
        Post: {
          author: (post, _args, context, info) =>
            batchDelegateToSchema({
              schema: { schema: users, defer: true },
              context,
              info,
              key: post.authorId,
              fieldName: 'users',
              argsFromKeys: ids => ({ ids }),
            }),
        },
      },
    });
    const gatewaySchema = stitchSchemas({
      subschemas: [{ schema: posts }, { schema: users, defer: true }],
    });
    const userType = gatewaySchema.getType('User') as any;
    const originalFast = userType.getFields().fast.resolve;
    userType.getFields().fast.resolve = (parent: any, args: any, context: any, info: any) => {
      fastParentIsProxy = types.isProxy(parent);
      return originalFast(parent, args, context, info);
    };
    const started = Date.now();
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse('{ posts { author { id ... @defer { fast } ... @defer { slow } } } }'),
    });
    const arrivals: Array<{ at: number; field: string }> = [];
    for await (const value of result as AsyncIterable<any>) {
      const data = value.incremental?.[0]?.data ?? value.data?.posts?.[0]?.author;
      if (data?.fast != null) {
        arrivals.push({ at: Date.now() - started, field: 'fast' });
      }
      if (data?.slow != null) {
        arrivals.push({ at: Date.now() - started, field: 'slow' });
      }
    }
    expect(fastParentIsProxy).toBe(false);
    expect(arrivals.map(arrival => arrival.field)).toEqual(['fast', 'slow']);
    expect(arrivals[1]!.at - arrivals[0]!.at).toBeGreaterThan(40);
  });

  it('keeps a descendant segment on a deferred batched error path', async () => {
    const users = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          users(ids: [ID!]!): [User]!
        }
        type User {
          id: ID!
          bad: Bad
        }
        type Bad {
          bad: String!
        }
      `,
      resolvers: {
        Query: { users: (_root, { ids }) => ids.map((id: string) => ({ id, bad: {} })) },
        Bad: {
          bad: () => {
            throw new Error('bad');
          },
        },
      },
    });
    const wrapper = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          wrapper: Wrapper
        }
        type Wrapper {
          user: User
        }
        type User {
          id: ID!
          bad: Bad
        }
        type Bad {
          bad: String!
        }
      `,
      resolvers: {
        Query: { wrapper: () => ({}) },
        Wrapper: {
          user: (_root, _args, context, info) =>
            batchDelegateToSchema({
              schema: users,
              context,
              info,
              key: 'u1',
              fieldName: 'users',
              argsFromKeys: ids => ({ ids }),
            }),
        },
      },
    });
    const gatewaySchema = stitchSchemas({
      subschemas: [{ schema: wrapper }, { schema: users }],
    });
    const deferred = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse('{ wrapper { user { id ... @defer { bad { bad } } } } }'),
    });
    const values: any[] = [];
    for await (const value of deferred as AsyncIterable<any>) {
      values.push(value);
    }
    expect(mergeIncrementalResults(values).errors?.map(error => error.path)).toEqual([
      ['wrapper', 'user', 'bad', 'bad'],
    ]);
    const immediate = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse('{ wrapper { user { id bad { bad } } } }'),
    });
    expect((immediate as any).errors?.map((error: { path: unknown }) => error.path)).toEqual([
      ['wrapper', 'user', 'bad', 'bad'],
    ]);
  });
});
