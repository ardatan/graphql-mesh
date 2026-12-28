import { readFileSync } from 'fs';
import { join } from 'path';
import { parse, print, type GraphQLSchema } from 'graphql';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { execute, normalizedExecutor } from '@graphql-tools/executor';
import { getBackboneExecutorBySchema } from '@graphql-tools/stitch';
import { getStitchedSchemaFromSupergraphSdl } from '../src/supergraph';
import { getStitchedSchemaFromLocalSchemas } from './getStitchedSchemaFromLocalSchemas';

it('should not do a fragment spread on a union', () => {
  const queries: string[] = [];

  const schema = getStitchedSchemaFromSupergraphSdl({
    supergraphSdl: readFileSync(join(__dirname, 'fixtures', 'supergraphs', 'c.graphql'), 'utf8'),
    onSubschemaConfig(subschemaConfig) {
      subschemaConfig.executor = function executor(request) {
        queries.push(print(request.document));
        return {};
      };
    },
  });

  execute({
    schema,
    document: parse(/* GraphQL */ `
      {
        fooBar {
          ... on Foo {
            name
          }
          ... on Bar {
            name
          }
        }
        mustFooBar {
          ... on Foo {
            name
          }
          ... on Bar {
            name
          }
        }
      }
    `),
  });

  expect(queries).toHaveLength(1);
  expect(queries[0]).toMatchInlineSnapshot(`
    "{
      fooBar {
        __typename
        ... on Foo {
          name
        }
        ... on Bar {
          name
        }
      }
      mustFooBar {
        __typename
        ... on Foo {
          name
        }
        ... on Bar {
          name
        }
      }
    }"
  `);
});

describe('one entity below several parents', () => {
  const subgraph = (typeDefs: string, resolvers: Record<string, any>) =>
    buildSubgraphSchema([{ typeDefs: parse(typeDefs), resolvers }]);

  function createSchema() {
    return getStitchedSchemaFromLocalSchemas({
      localSchemas: {
        shops: subgraph(
          /* GraphQL */ `
            type Query {
              first: Shop
              all: [Shop]
              order: Order
            }
            type Shop @key(fields: "id") {
              id: ID!
            }
            type Order @key(fields: "id") {
              id: ID!
            }
          `,
          {
            Query: {
              first: () => ({ id: 's1' }),
              all: () => [{ id: 's1' }, { id: 's1' }],
              order: () => ({ id: 'o1' }),
            },
          },
        ),
        orders: subgraph(
          /* GraphQL */ `
            type Order @key(fields: "id") {
              id: ID!
              shop: Shop
            }
            type Shop @key(fields: "id") {
              id: ID!
            }
          `,
          { Order: { shop: () => ({ id: 's1' }) } },
        ),
        catalog: subgraph(
          /* GraphQL */ `
            type Shop @key(fields: "id") {
              id: ID!
              book: Book
              books: [Book]
            }
            type Book @key(fields: "id") {
              id: ID!
              title: String
              next: Book
            }
          `,
          {
            Shop: {
              book: () => ({ id: 'b1', title: 'one' }),
              books: () => [null, { id: 'b1', title: 'one' }],
            },
            Book: { next: () => ({ id: 'b2', title: 'two' }) },
          },
        ),
        stock: subgraph(
          /* GraphQL */ `
            type Book @key(fields: "id") {
              id: ID!
              stock(n: Int): String
            }
          `,
          {
            Book: { stock: ({ id }: { id: string }, { n }: { n?: number }) => `${id}:${n ?? 0}` },
          },
        ),
      },
    });
  }

  const executors = {
    direct: (schema: GraphQLSchema, query: string) =>
      getBackboneExecutorBySchema(schema)({ document: parse(query), variables: {}, context: {} }),
    schema: (schema: GraphQLSchema, query: string) =>
      normalizedExecutor({ schema, document: parse(query) }),
  };
  const cases: Array<[string, string, object]> = [
    [
      'an object',
      '{ first { book { stock(n: 1) } } all { book { stock } } }',
      {
        first: { book: { stock: 'b1:1' } },
        all: [{ book: { stock: 'b1:0' } }, { book: { stock: 'b1:0' } }],
      },
    ],
    [
      'a list',
      '{ first { books { stock(n: 1) } } all { books { stock } } }',
      {
        first: { books: [null, { stock: 'b1:1' }] },
        all: [{ books: [null, { stock: 'b1:0' }] }, { books: [null, { stock: 'b1:0' }] }],
      },
    ],
    [
      'a deeper object',
      '{ first { book { next { stock(n: 1) } } } all { book { next { stock } } } }',
      {
        first: { book: { next: { stock: 'b2:1' } } },
        all: [{ book: { next: { stock: 'b2:0' } } }, { book: { next: { stock: 'b2:0' } } }],
      },
    ],
    [
      'an object one level down',
      '{ first { book { title stock(n: 1) } } order { shop { book { title stock } } } }',
      {
        first: { book: { title: 'one', stock: 'b1:1' } },
        order: { shop: { book: { title: 'one', stock: 'b1:0' } } },
      },
    ],
    [
      'two objects with the same fields',
      '{ first { book { stock } } all { book { stock } } }',
      {
        first: { book: { stock: 'b1:0' } },
        all: [{ book: { stock: 'b1:0' } }, { book: { stock: 'b1:0' } }],
      },
    ],
  ];
  for (const [name, run] of Object.entries(executors)) {
    describe(`${name} executor`, () => {
      for (const [what, query, data] of cases) {
        it(`keeps the fields below ${what} apart`, async () => {
          expect(await run(await createSchema(), query)).toEqual({ data });
        });
      }
    });
  }
});
