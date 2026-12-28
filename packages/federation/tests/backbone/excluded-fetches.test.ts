import { GraphQLSchema, parse } from 'graphql';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { normalizedExecutor } from '@graphql-tools/executor';
import { getStitchedSchemaFromLocalSchemas } from '../getStitchedSchemaFromLocalSchemas';

describe('fetches for fields that `@skip` and `@include` exclude', () => {
  const book = (n: number) => ({ __typename: 'Book', id: `b${n}`, isbn: `isbn-${n}` });
  const number = (ref: { id?: string; isbn?: string }) => Number((ref.id ?? ref.isbn)!.slice(-1));
  const federated = (typeDefs: string, resolvers: Record<string, any>) =>
    buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.3"
              import: ["@key", "@external", "@requires"]
            )
          ${typeDefs}
        `),
        resolvers,
      },
    ]);
  const localSchemas = {
    CATALOG: federated(
      /* GraphQL */ `
        type Query {
          book: Book
        }
        type Book @key(fields: "id") @key(fields: "isbn") {
          id: ID!
          isbn: String
          title: String
          weight: Int
          maker: Maker
        }
        type Maker @key(fields: "id") {
          id: ID!
        }
      `,
      {
        Query: { book: () => book(1) },
        Book: {
          isbn: (ref: any) => `isbn-${number(ref)}`,
          title: (ref: any) => `title-${number(ref)}`,
          weight: (ref: any) => number(ref) * 100,
          maker: (ref: any) => ({ id: `m${number(ref)}` }),
        },
      },
    ),
    SOCIAL: federated(
      /* GraphQL */ `
        type Query {
          social: String
        }
        type Book @key(fields: "id") {
          id: ID!
          related: Book
        }
      `,
      { Book: { related: (ref: any) => book(number(ref) + 1) } },
    ),
    STOCK: federated(
      /* GraphQL */ `
        type Query {
          stocked: String
        }
        type Book @key(fields: "isbn") {
          isbn: String
          stock: Int
          weight: Int @external
          shipping: Int @requires(fields: "weight")
        }
        type Maker @key(fields: "id") {
          id: ID!
          open: Boolean
        }
      `,
      {
        Book: {
          stock: (ref: any) => number(ref) * 10,
          shipping: (ref: any) => ref.weight / 10,
        },
        Maker: { open: () => true },
      },
    ),
    PRICES: federated(
      /* GraphQL */ `
        type Query {
          priced: String
        }
        type Book @key(fields: "id") {
          id: ID!
          price: Int
          weight: Int @external
          freight: Int @requires(fields: "weight")
          shipping: Int @external
          total: Int @requires(fields: "shipping")
        }
      `,
      {
        Book: {
          price: (ref: any) => number(ref),
          freight: (ref: any) => ref.weight / 100,
          total: (ref: any) => ref.shipping + number(ref),
        },
      },
    ),
  };
  const requests: string[] = [];
  let schema: GraphQLSchema;
  beforeAll(async () => {
    schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas,
      onSubgraphExecute: subgraph => requests.push(subgraph),
    });
  });

  const execute = async (document: string, variableValues: Record<string, boolean>) => {
    requests.length = 0;
    const result: any = await normalizedExecutor({
      schema,
      document: parse(document),
      variableValues,
    });
    expect(result.errors).toBeUndefined();
    return { ...result.data.book, requests: [...requests] };
  };

  const withoutStock = ['CATALOG', 'SOCIAL', 'CATALOG'];
  const withStock = [...withoutStock, 'STOCK'];

  it.each([
    { name: 'a field', selection: 'related { title stock @include(if: $a) }' },
    { name: 'a field with @skip', selection: 'related { title stock @skip(if: $b) }' },
    { name: 'a parent field', selection: 'related { title } related @include(if: $a) { stock }' },
    { name: 'an inline fragment', selection: 'related { title ... @include(if: $a) { stock } }' },
    { name: 'a named fragment', selection: 'related { title ...Stock @include(if: $a) }' },
    {
      name: 'both directives',
      selection: 'related { title stock @include(if: $a) @skip(if: $b) }',
    },
    {
      name: 'nested conditions',
      selection: 'related { title ... @skip(if: $b) { stock @include(if: $a) } }',
    },
    {
      name: 'the same field twice',
      selection: 'related { title stock @include(if: $a) ... @skip(if: $b) { stock } }',
    },
  ])('sends none for $name', async ({ selection }) => {
    const document = /* GraphQL */ `
      query ($a: Boolean!, $b: Boolean!) {
        book {
          ${selection}
        }
      }
      ${selection.includes('...Stock') ? 'fragment Stock on Book { stock }' : ''}
    `;
    // The plan of the first request is used again, so the order must not matter.
    for (const a of [false, true, false]) {
      expect(await execute(document, { a, b: !a })).toEqual({
        related: { title: 'title-2', ...(a ? { stock: 20 } : {}) },
        requests: a ? withStock : withoutStock,
      });
    }
  });

  it('sends none for the keys that only an excluded field needs', async () => {
    const document = /* GraphQL */ `
      query ($a: Boolean!) {
        book {
          related {
            id
            stock @include(if: $a)
          }
        }
      }
    `;
    expect(await execute(document, { a: false })).toEqual({
      related: { id: 'b2' },
      requests: ['CATALOG', 'SOCIAL'],
    });
    expect(await execute(document, { a: true })).toEqual({
      related: { id: 'b2', stock: 20 },
      requests: withStock,
    });
  });

  it('still loads an excluded field that another field requires', async () => {
    const document = /* GraphQL */ `
      query ($a: Boolean!, $b: Boolean!) {
        book {
          related {
            id
            grams: weight @include(if: $a)
            shipping @include(if: $b)
          }
        }
      }
    `;
    expect(await execute(document, { a: false, b: true })).toEqual({
      related: { id: 'b2', shipping: 20 },
      requests: withStock,
    });
    expect(await execute(document, { a: true, b: false })).toEqual({
      related: { id: 'b2', grams: 200 },
      requests: withoutStock,
    });
    expect(await execute(document, { a: false, b: false })).toEqual({
      related: { id: 'b2' },
      requests: ['CATALOG', 'SOCIAL'],
    });
  });

  it('sends none for an excluded field in a fetch that also loads other fields', async () => {
    const document = /* GraphQL */ `
      query ($a: Boolean!) {
        book {
          related {
            price
            freight @include(if: $a)
          }
        }
      }
    `;
    expect(await execute(document, { a: false })).toEqual({
      related: { price: 2 },
      requests: ['CATALOG', 'SOCIAL', 'PRICES'],
    });
    const { related } = await execute(document, { a: true });
    expect(related).toEqual({ price: 2, freight: 2 });
    expect(requests).toContain('PRICES');
    expect(requests.filter(subgraph => subgraph === 'CATALOG')).toHaveLength(2);
  });

  it('keeps what an entity requires when it is excluded at another path', async () => {
    const document = /* GraphQL */ `
      query ($a: Boolean!) {
        book {
          first: related {
            total @include(if: $a)
          }
          related {
            total
            isbn
            stock
          }
        }
      }
    `;
    // Both paths return the same book, so one request asks for its `total` only once.
    for (const a of [false, true]) {
      expect(await execute(document, { a })).toMatchObject({
        first: a ? { total: 22 } : {},
        related: { total: 22, isbn: 'isbn-2', stock: 20 },
      });
    }
  });

  it('still sends one that loads the same fields for another path', async () => {
    const document = /* GraphQL */ `
      query ($a: Boolean!) {
        book {
          stock
          related {
            title
            stock @include(if: $a)
          }
        }
      }
    `;
    const { related } = await execute(document, { a: false });
    expect(related).toEqual({ title: 'title-2' });
    expect(requests).toContain('STOCK');
  });

  it('sends none for one of several lists of a batch', async () => {
    const document = /* GraphQL */ `
      query ($a: Boolean!, $b: Boolean!) {
        book {
          ... @include(if: $b) {
            stock
          }
          stock
          maker {
            id
            open @skip(if: $b)
          }
          maker @skip(if: $a) {
            open
          }
        }
      }
    `;
    expect(await execute(document, { a: true, b: true })).toEqual({
      stock: 10,
      maker: { id: 'm1' },
      requests: ['CATALOG', 'STOCK'],
    });
    expect(await execute(document, { a: false, b: true })).toMatchObject({
      stock: 10,
      maker: { id: 'm1', open: true },
    });
  });

  it('uses the default value of a variable', async () => {
    const document = /* GraphQL */ `
      query ($a: Boolean = false) {
        book {
          related {
            title
            stock @include(if: $a)
          }
        }
      }
    `;
    expect((await execute(document, {})).requests).toEqual(withoutStock);
    expect((await execute(document, { a: true })).requests).toEqual(withStock);
  });
});
