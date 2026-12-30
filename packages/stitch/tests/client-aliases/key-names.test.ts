import { GraphQLError, parse, type ExecutionResult } from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { getBackboneExecutorBySchema } from '../../src/backbone/index.js';
import { stitchSchemas } from '../../src/stitchSchemas.js';
import { expectIsolatedId, idHintResolvers, idHintTypeDefs } from './helpers.js';

describe('client aliases that take a name Stitching needs', () => {
  it('runs a local resolver once when the field is selected under a key name', async () => {
    let calls = 0;
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Item {
                id: ID!
                title: String
              }
              type Query {
                item: Item
              }
            `,
            resolvers: { Query: { item: () => ({ id: '1', title: 'Title' }) } },
          }),
        },
      ],
      typeDefs: [
        /* GraphQL */ `
          extend type Item {
            label: String
          }
        `,
        idHintTypeDefs,
      ],
      resolvers: {
        Item: {
          label: () => {
            calls += 1;
            return `Label ${calls}`;
          },
          ...idHintResolvers.Item,
        },
      },
    });
    expectIsolatedId(schema, '{ item { id: label title } }');
    const result = await getBackboneExecutorBySchema(schema)({
      document: parse('{ item { id: label title } }'),
      context: {},
    });
    expect(result).toEqual({ data: { item: { id: 'Label 1', title: 'Title' } } });
    expect(calls).toBe(1);
  });

  it('keeps the deeper path of an error thrown by a local resolver', async () => {
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Item {
                id: ID!
                title: String
              }
              type Query {
                item: Item
              }
            `,
            resolvers: {
              Query: { item: () => ({ id: '1', title: 'Title' }) },
            },
          }),
        },
      ],
      typeDefs: [
        /* GraphQL */ `
          extend type Item {
            note: String
          }
        `,
        idHintTypeDefs,
      ],
      resolvers: {
        Item: {
          ...idHintResolvers.Item,
          note: (parent, args, context, info) => {
            void parent;
            void args;
            void context;
            const path: Array<string | number> = [];
            for (let node = info.path; node; node = node.prev) {
              path.unshift(node.key);
            }
            throw new GraphQLError('missing name', { path: [...path, 'name'] });
          },
        },
      },
    });
    expectIsolatedId(schema, '{ item { title id: note } }');
    const execute = getBackboneExecutorBySchema(schema);
    const plain = (await execute({
      document: parse('{ item { title other: note } }'),
      context: {},
    })) as ExecutionResult;
    const aliased = (await execute({
      document: parse('{ item { title id: note } }'),
      context: {},
    })) as ExecutionResult;

    expect(plain.errors?.[0]?.path).toEqual(['item', 'other', 'name']);
    expect(aliased.errors?.[0]?.path).toEqual(['item', 'id', 'name']);
  });

  it('treats input object fields in either order as the same selection', async () => {
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              input Options {
                a: Int
                b: Int
              }
              type Detail {
                left: String
                right: String
              }
              type Item {
                id: ID!
                details(options: Options): Detail
              }
              type Query {
                item: Item
              }
            `,
            resolvers: {
              Query: {
                item: () => ({ id: '1', details: { left: 'L', right: 'R' } }),
              },
              Item: {
                details: (item: { details: { left: string; right: string } }) => item.details,
              },
            },
          }),
        },
      ],
      typeDefs: idHintTypeDefs,
      resolvers: idHintResolvers,
    });
    expectIsolatedId(
      schema,
      `{
        item {
          id: details(options: { a: 1, b: 2 }) { left }
          id: details(options: { b: 2, a: 1 }) { right }
        }
      }`,
    );
    const result = await getBackboneExecutorBySchema(schema)({
      document: parse(`{
        item {
          id: details(options: { a: 1, b: 2 }) { left }
          id: details(options: { b: 2, a: 1 }) { right }
        }
      }`),
      context: {},
    });
    expect(result).toEqual({ data: { item: { id: { left: 'L', right: 'R' } } } });
  });
});
