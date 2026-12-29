import { readFileSync } from 'fs';
import { join } from 'path';
import {
  getOperationAST,
  parse,
  print,
  validate,
  type FragmentDefinitionNode,
  type GraphQLSchema,
} from 'graphql';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { execute, normalizedExecutor } from '@graphql-tools/executor';
import { buildQueryPlan, getBackboneExecutorBySchema } from '@graphql-tools/stitch';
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

describe('fields provided and batched below nested entities', () => {
  const subgraph = (typeDefs: string, resolvers: Record<string, any>) =>
    buildSubgraphSchema([{ typeDefs: parse(typeDefs), resolvers }]);
  const chain = (typeName: string, last: string) =>
    [
      ...Array.from(
        { length: 10 },
        (_, i) => `fragment F${i} on ${typeName} { id ...F${i + 1} ...F${i + 1} }`,
      ),
      `fragment F10 on ${typeName} { ${last} }`,
    ].join('\n');
  const user = (id: string) => ({ id, nick: `nick of ${id}`, age: id.length });

  async function run(query: string) {
    const fetches: string[] = [];
    const schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas: {
        catalog: subgraph(
          /* GraphQL */ `
            type Query {
              toy: Toy
            }
            type Toy @key(fields: "id") {
              id: ID!
            }
          `,
          { Query: { toy: () => ({ id: 't1' }) } },
        ),
        social: subgraph(
          /* GraphQL */ `
            type Toy @key(fields: "id") {
              id: ID!
              review: Review
              author: User @provides(fields: "friend { nick }")
            }
            type Review @key(fields: "id") {
              id: ID!
              box: Box @provides(fields: "owner { nick }")
            }
            type Box {
              owner: User @provides(fields: "age")
            }
            type User @key(fields: "id") {
              id: ID!
              nick: String @external
              age: Int @external
              friend: Friend
            }
            type Friend @key(fields: "id") {
              id: ID!
              nick: String @external
            }
          `,
          {
            Toy: {
              review: () => ({ id: 'r1' }),
              author: () => ({ id: 'u1', friend: user('f1') }),
            },
            Review: { box: () => ({ owner: user('u333') }) },
          },
        ),
        accounts: subgraph(
          /* GraphQL */ `
            type User @key(fields: "id") {
              id: ID!
              nick: String
              age: Int
            }
            type Friend @key(fields: "id") {
              id: ID!
              nick: String
            }
          `,
          {
            User: { __resolveReference: ({ id }: { id: string }) => user(id) },
            Friend: { __resolveReference: ({ id }: { id: string }) => user(id) },
          },
        ),
      },
      onSubgraphExecute: name => {
        fetches.push(name.toLowerCase());
      },
    });
    const result = await normalizedExecutor({ schema, document: parse(query) });
    return { result, fetches, schema };
  }

  it('uses both inherited and own @provides of a field', async () => {
    const { result, fetches } = await run('{ toy { review { box { owner { nick age } } } } }');
    expect(result).toEqual({
      data: { toy: { review: { box: { owner: { nick: 'nick of u333', age: 4 } } } } },
    });
    expect(fetches).toEqual(['catalog', 'social']);
  });

  it('uses @provides below an entity that another entity returns', async () => {
    const query = '{ toy { author { friend { nick } } } }';
    const { result, fetches, schema } = await run(query);
    const { plan } = buildQueryPlan(schema, getOperationAST(parse(query))!, {});
    const social = plan.nodes.find(node => 'subschema' in node && node.subschema.name === 'SOCIAL');
    expect(social && 'selectionSet' in social && print(social.selectionSet!)).toContain('nick');
    expect(result).toEqual({
      data: { toy: { author: { friend: { nick: 'nick of f1' } } } },
    });
    expect(fetches).toEqual(['catalog', 'social']);
  });

  it('batches conflicting fields inside a shared fragment chain', async () => {
    const fetches: string[] = [];
    const invalid: string[] = [];
    const localSchemas = {
      shop: subgraph(
        /* GraphQL */ `
          type Query {
            cart: Cart
            variant: Variant
          }
          type Cart @key(fields: "id") {
            id: ID!
          }
          type Variant @key(fields: "id") {
            id: ID!
          }
        `,
        { Query: { cart: () => ({ id: 'c1' }), variant: () => ({ id: 'v1' }) } },
      ),
      shipping: subgraph(
        /* GraphQL */ `
          type Cart @key(fields: "id") {
            id: ID!
            item: Item
          }
          type Variant @key(fields: "id") {
            id: ID!
            item: Option
          }
          type Item @key(fields: "id") {
            id: ID!
            weight: Int!
          }
          type Option @key(fields: "id") {
            id: ID!
            weight: Int
          }
        `,
        {
          Cart: { item: () => ({ id: 'i1' }) },
          Variant: { item: () => ({ id: 'o1' }) },
          Item: { weight: () => 1 },
          Option: { weight: () => 2 },
        },
      ),
    };
    const schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas,
      onSubgraphExecute: (name, request) => {
        const subgraphName = name.toLowerCase() as keyof typeof localSchemas;
        fetches.push(subgraphName);
        for (const error of validate(localSchemas[subgraphName], request.document)) {
          invalid.push(error.message);
        }
      },
    });
    const result = await normalizedExecutor({
      schema,
      document: parse(
        `{ cart { item { ...F0 } } variant { item { weight } } }\n${chain('Item', 'weight')}`,
      ),
    });
    expect(result).toEqual({
      data: { cart: { item: { id: 'i1', weight: 1 } }, variant: { item: { weight: 2 } } },
    });
    expect(invalid).toEqual([]);
    expect(fetches).toEqual(['shop', 'shipping']);
  });

  it('keeps @provides inside a shared fragment on an interface', async () => {
    const schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas: {
        catalog: subgraph(
          /* GraphQL */ `
            type Query {
              toy: Toy
            }
            type Toy @key(fields: "id") {
              id: ID!
            }
          `,
          { Query: { toy: () => ({ id: 't1' }) } },
        ),
        social: subgraph(
          /* GraphQL */ `
            type Toy @key(fields: "id") {
              id: ID!
              author: User @provides(fields: "friend { next { nick } }")
            }
            type User @key(fields: "id") {
              id: ID!
              friend: Friend
            }
            interface FriendLike {
              id: ID!
              next: Friend
            }
            type Friend implements FriendLike @key(fields: "id") {
              id: ID!
              next: Friend
              nick: String @external
            }
          `,
          {
            Toy: {
              author: () => ({ id: 'u1', friend: { id: 'f1', next: user('f2') } }),
            },
          },
        ),
        accounts: subgraph(
          /* GraphQL */ `
            type User @key(fields: "id") {
              id: ID!
              name: String
            }
            type Friend @key(fields: "id") {
              id: ID!
              nick: String
            }
          `,
          { Friend: { __resolveReference: ({ id }: { id: string }) => user(id) } },
        ),
      },
    });
    const fragments = [
      ...Array.from(
        { length: 10 },
        (_, i) => `fragment F${i} on Friend { id ...F${i + 1} ...F${i + 1} }`,
      ),
      'fragment F10 on FriendLike { next { nick } }',
    ].join('\n');
    const document = parse(`{ toy { author { friend { ...F0 } } } }\n${fragments}`);
    const definitions = Object.fromEntries(
      document.definitions.slice(1).map(def => {
        const fragment = def as FragmentDefinitionNode;
        return [fragment.name.value, fragment];
      }),
    );
    const { plan } = buildQueryPlan(schema, getOperationAST(document)!, definitions);
    const social = plan.nodes.find(node => 'subschema' in node && node.subschema.name === 'SOCIAL');
    expect(social && 'document' in social && print(social.document!)).toContain('nick');
    const result = await normalizedExecutor({ schema, document });
    expect(result).toEqual({
      data: { toy: { author: { friend: { id: 'f1', next: { nick: 'nick of f2' } } } } },
    });
  });
});
