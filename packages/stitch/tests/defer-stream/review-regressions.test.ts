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
    const timer = setTimeout(() => gate.release(), 2000);
    const { values } = await collectIncremental(result, gate.release);
    clearTimeout(timer);
    expect(values[0]).toMatchObject({
      data: { a: { id: '1' }, b: { id: '1' } },
      hasNext: true,
    });
    expect(mergeIncrementalResults(values)).toEqual({
      data: { a: { id: '1', slow: 'done' }, b: { id: '1', slow: 'done' } },
    });
  });
});
