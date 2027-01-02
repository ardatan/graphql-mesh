import { parse } from 'graphql';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { normalizedExecutor } from '@graphql-tools/executor';
import { getStitchedSchemaFromLocalSchemas } from '../getStitchedSchemaFromLocalSchemas';

function favoriteSchemas() {
  return {
    library: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key"])
          interface Media {
            id: ID!
          }
          type Book implements Media @key(fields: "id") {
            id: ID!
            title: String
            reviews: [Review]
          }
          type Movie implements Media @key(fields: "id") {
            id: ID!
            title: String
          }
          type Review {
            id: ID!
            book: Book
          }
          type Query {
            favorite: Media
          }
        `),
        resolvers: {
          Query: { favorite: () => ({ __typename: 'Book', id: 'b1', title: 'Dune' }) },
          Book: {
            __resolveReference: ({ id }: { id: string }) => ({ id, title: 'Dune' }),
            reviews: () => [{ id: 'r1', book: { id: 'b1' } }],
          },
          Media: { __resolveType: (obj: { __typename?: string }) => obj.__typename ?? 'Book' },
        },
      },
    ]),
    catalog: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key", "@external"])
          extend type Book @key(fields: "id") {
            id: ID! @external
            isbn: String
          }
        `),
        resolvers: {
          Book: {
            __resolveReference: ({ id }: { id: string }) => ({ id, isbn: '978-0441172719' }),
          },
        },
      },
    ]),
    shelves: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.3"
              import: ["@key", "@external", "@requires"]
            )
          extend type Book @key(fields: "id") {
            id: ID! @external
            isbn: String @external
            shelf: String @requires(fields: "isbn")
          }
        `),
        resolvers: {
          Book: {
            __resolveReference: (ref: unknown) => ref,
            shelf: (book: { isbn?: string }) => `shelf of ${book.isbn}`,
          },
        },
      },
    ]),
  };
}

function sharedCodeSchemas() {
  return {
    library: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key"])
          interface Media {
            id: ID!
          }
          type Book implements Media @key(fields: "id") {
            id: ID!
            title: String
            reviews: [Review]
          }
          type Movie implements Media @key(fields: "id") {
            id: ID!
            title: String
            code: String
          }
          type Review {
            id: ID!
            book: Book
          }
          type Query {
            favorite: Media
          }
        `),
        resolvers: {
          Query: { favorite: () => ({ __typename: 'Book', id: 'b1', title: 'Dune' }) },
          Book: {
            __resolveReference: ({ id }: { id: string }) => ({ id, title: 'Dune' }),
            reviews: () => [{ id: 'r1', book: { id: 'b1' } }],
          },
          Movie: { code: () => 'M1' },
          Media: { __resolveType: (obj: { __typename?: string }) => obj.__typename ?? 'Book' },
        },
      },
    ]),
    catalog: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key", "@external"])
          extend type Book @key(fields: "id") {
            id: ID! @external
            code: String
          }
        `),
        resolvers: {
          Book: {
            __resolveReference: ({ id }: { id: string }) => ({ id, code: 'C1' }),
          },
        },
      },
    ]),
    shelves: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.3"
              import: ["@key", "@external", "@requires"]
            )
          extend type Book @key(fields: "id") {
            id: ID! @external
            code: String @external
            shelf: String @requires(fields: "code")
          }
        `),
        resolvers: {
          Book: {
            __resolveReference: (ref: unknown) => ref,
            shelf: (book: { code?: string }) => `shelf of ${book.code}`,
          },
        },
      },
    ]),
  };
}

function groupedSiblingSchemas() {
  return {
    library: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key"])
          type Book @key(fields: "id") {
            id: ID!
            reviews: [Review]
          }
          type Other {
            isbn: String
          }
          type Review {
            id: ID!
            book: Book
          }
          type Query {
            book: Book
            other: Other
          }
        `),
        resolvers: {
          Query: {
            book: () => ({ id: 'b1' }),
            other: () => ({ isbn: 'other-isbn' }),
          },
          Book: {
            __resolveReference: ({ id }: { id: string }) => ({ id }),
            reviews: () => [{ id: 'r1', book: { id: 'b1' } }],
          },
        },
      },
    ]),
    catalog: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key", "@external"])
          extend type Book @key(fields: "id") {
            id: ID! @external
            isbn: String
          }
        `),
        resolvers: {
          Book: {
            __resolveReference: ({ id }: { id: string }) => ({ id, isbn: '978-0441172719' }),
          },
        },
      },
    ]),
    shelves: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.3"
              import: ["@key", "@external", "@requires"]
            )
          extend type Book @key(fields: "id") {
            id: ID! @external
            isbn: String @external
            shelf: String @requires(fields: "isbn")
          }
        `),
        resolvers: {
          Book: {
            __resolveReference: (ref: unknown) => ref,
            shelf: (book: { isbn?: string }) => `shelf of ${book.isbn}`,
          },
        },
      },
    ]),
  };
}

function nestedMakerSchemas() {
  return {
    library: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key"])
          type Book @key(fields: "id") {
            id: ID!
            maker: Maker
            reviews: [Review]
          }
          type Maker @key(fields: "id") {
            id: ID!
          }
          type Review {
            id: ID!
            book: Book
          }
          type OtherMaker {
            name: String
          }
          type Other {
            maker: OtherMaker
          }
          type Query {
            book: Book
            other: Other
          }
        `),
        resolvers: {
          Query: {
            book: () => ({ id: 'b1', maker: { id: 'm1' } }),
            other: () => ({ maker: { name: 'OtherAda' } }),
          },
          Book: {
            __resolveReference: ({ id }: { id: string }) => ({ id, maker: { id: 'm1' } }),
            reviews: () => [{ id: 'r1', book: { id: 'b1', maker: { id: 'm1' } } }],
          },
          Maker: {
            __resolveReference: ({ id }: { id: string }) => ({ id }),
          },
        },
      },
    ]),
    catalog: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key", "@external"])
          extend type Maker @key(fields: "id") {
            id: ID! @external
            name: String
          }
        `),
        resolvers: {
          Maker: {
            __resolveReference: ({ id }: { id: string }) => ({ id, name: 'Ada' }),
          },
        },
      },
    ]),
    shelves: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.3"
              import: ["@key", "@external", "@requires"]
            )
          extend type Book @key(fields: "id") {
            id: ID! @external
            maker: Maker @external
            shelf: String @requires(fields: "maker { name }")
          }
          extend type Maker @key(fields: "id") {
            id: ID! @external
            name: String @external
          }
        `),
        resolvers: {
          Book: {
            __resolveReference: (ref: unknown) => ref,
            shelf: (book: { maker?: { name?: string } }) => `shelf of ${book.maker?.name}`,
          },
        },
      },
    ]),
  };
}

function splitRootMakerSchemas() {
  return {
    library: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key", "@shareable"])
          type Book @key(fields: "id") {
            id: ID!
            maker: Maker @shareable
            reviews: [Review] @shareable
          }
          type Maker @key(fields: "id") {
            id: ID!
          }
          type Review {
            id: ID! @shareable
            book: Book @shareable
          }
          type Query {
            book: Book
          }
        `),
        resolvers: {
          Query: { book: () => ({ id: 'b1', maker: { id: 'm1' } }) },
          Book: {
            __resolveReference: ({ id }: { id: string }) => ({ id, maker: { id: 'm1' } }),
            reviews: () => [{ id: 'r1', book: { id: 'b1', maker: { id: 'm1' } } }],
          },
          Maker: { __resolveReference: ({ id }: { id: string }) => ({ id }) },
        },
      },
    ]),
    featured: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key", "@shareable"])
          type Book @key(fields: "id") {
            id: ID!
            maker: Maker @shareable
            reviews: [Review] @shareable
          }
          type Maker @key(fields: "id") {
            id: ID!
            name: String @shareable
          }
          type Review {
            id: ID! @shareable
            book: Book @shareable
          }
          type Query {
            book2: Book
          }
        `),
        resolvers: {
          Query: {
            book2: () => ({
              id: 'b2',
              maker: { id: 'm2', name: 'Bea' },
              reviews: [{ id: 'r2', book: { id: 'b2', maker: { id: 'm2', name: 'Bea' } } }],
            }),
          },
          Book: {
            __resolveReference: ({ id }: { id: string }) => ({ id }),
            reviews: () => [{ id: 'r2', book: { id: 'b2', maker: { id: 'm2', name: 'Bea' } } }],
          },
          Maker: { __resolveReference: ({ id }: { id: string }) => ({ id }) },
        },
      },
    ]),
    catalog: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.3"
              import: ["@key", "@external", "@shareable"]
            )
          extend type Maker @key(fields: "id") {
            id: ID! @external
            name: String @shareable
          }
        `),
        resolvers: {
          Maker: {
            __resolveReference: ({ id }: { id: string }) => ({
              id,
              name: id === 'm2' ? 'Bea' : 'Ada',
            }),
          },
        },
      },
    ]),
    shelves: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.3"
              import: ["@key", "@external", "@requires"]
            )
          extend type Book @key(fields: "id") {
            id: ID! @external
            maker: Maker @external
            shelf: String @requires(fields: "maker { name }")
          }
          extend type Maker @key(fields: "id") {
            id: ID! @external
            name: String @external
          }
        `),
        resolvers: {
          Book: {
            __resolveReference: (ref: unknown) => ref,
            shelf: (book: { maker?: { name?: string } }) => `shelf of ${book.maker?.name}`,
          },
        },
      },
    ]),
  };
}

function abstractMakerSchemas() {
  return {
    library: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key"])
          type Book @key(fields: "id") {
            id: ID!
            maker: Maker
            reviews: [Review]
          }
          interface Maker {
            id: ID!
          }
          type Person implements Maker @key(fields: "id") {
            id: ID!
          }
          type Review {
            id: ID!
            book: Book
          }
          type Query {
            book: Book
          }
        `),
        resolvers: {
          Query: {
            book: () => ({
              id: 'b1',
              maker: { __typename: 'Person', id: 'm1' },
            }),
          },
          Book: {
            __resolveReference: ({ id }: { id: string }) => ({
              id,
              maker: { __typename: 'Person', id: 'm1' },
            }),
            reviews: () => [
              { id: 'r1', book: { id: 'b1', maker: { __typename: 'Person', id: 'm1' } } },
            ],
          },
          Person: {
            __resolveReference: ({ id }: { id: string }) => ({ id }),
          },
          Maker: {
            __resolveType: (obj: { __typename?: string }) => obj.__typename ?? 'Person',
          },
        },
      },
    ]),
    catalog: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key", "@external"])
          extend type Person @key(fields: "id") {
            id: ID! @external
            name: String
          }
        `),
        resolvers: {
          Person: {
            __resolveReference: ({ id }: { id: string }) => ({ id, name: 'Paul' }),
          },
        },
      },
    ]),
    shelves: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.3"
              import: ["@key", "@external", "@requires"]
            )
          extend type Book @key(fields: "id") {
            id: ID! @external
            maker: Maker @external
            shelf: String @requires(fields: "maker { ... on Person { name } }")
          }
          interface Maker {
            id: ID!
          }
          type Person implements Maker @key(fields: "id") {
            id: ID!
            name: String @external
          }
        `),
        resolvers: {
          Book: {
            __resolveReference: (ref: unknown) => ref,
            shelf: (book: { maker?: { name?: string } }) => `shelf of ${book.maker?.name}`,
          },
          Maker: {
            __resolveType: (obj: { __typename?: string }) => obj.__typename ?? 'Person',
          },
        },
      },
    ]),
  };
}

function shipSchemas() {
  return {
    books: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key"])
          type Book @key(fields: "id") {
            id: ID!
            reviews: [Review]
          }
          type Review {
            id: ID!
            book: Book
          }
          type Query {
            book: Book
          }
        `),
        resolvers: {
          Query: { book: () => ({ id: 'b1' }) },
          Book: {
            __resolveReference: ({ id }: { id: string }) => ({ id }),
            reviews: () => [{ id: 'r1', book: { id: 'b1' } }],
          },
        },
      },
    ]),
    catalog: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key", "@external"])
          extend type Book @key(fields: "id") {
            id: ID! @external
            price: Int
            weight: Int
          }
        `),
        resolvers: {
          Book: {
            __resolveReference: ({ id }: { id: string }) => ({ id, price: 10, weight: 2 }),
          },
        },
      },
    ]),
    shipping: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.3"
              import: ["@key", "@external", "@requires"]
            )
          extend type Book @key(fields: "id") {
            id: ID! @external
            price: Int @external
            weight: Int @external
            ship: String @requires(fields: "price weight")
          }
        `),
        resolvers: {
          Book: {
            __resolveReference: (ref: unknown) => ref,
            ship: (book: { price?: number; weight?: number }) =>
              `ship-${book.price}-${book.weight}`,
          },
        },
      },
    ]),
  };
}

async function executeCounted(
  localSchemas: Record<string, ReturnType<typeof buildSubgraphSchema>>,
  query: string,
) {
  const calls: string[] = [];
  const schema = await getStitchedSchemaFromLocalSchemas({
    localSchemas,
    onSubgraphExecute(name) {
      calls.push(name);
    },
  });
  const result: any = await normalizedExecutor({
    schema,
    document: parse(query),
  });
  return { result, calls };
}

describe('@requires inputs for mixed-path entity prefetch', () => {
  it('loads isbn before shelf when favorite returns the book and a nested review returns the same book', async () => {
    const { result, calls } = await executeCounted(
      favoriteSchemas(),
      `{ favorite { ... on Book { shelf reviews { book { shelf } } } } }`,
    );
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      favorite: {
        shelf: 'shelf of 978-0441172719',
        reviews: [{ book: { shelf: 'shelf of 978-0441172719' } }],
      },
    });
    expect(calls).toHaveLength(3);
  });

  it('does not treat a Movie field selection as supplying the same Book requires input', async () => {
    const schemas = sharedCodeSchemas();
    const inline = await executeCounted(
      schemas,
      `{ favorite { ... on Movie { code } ... on Book { shelf reviews { book { shelf } } } } }`,
    );
    expect(inline.result.errors).toBeUndefined();
    expect(inline.result.data).toEqual({
      favorite: {
        shelf: 'shelf of C1',
        reviews: [{ book: { shelf: 'shelf of C1' } }],
      },
    });
    expect(inline.calls).toHaveLength(3);

    const named = await executeCounted(
      schemas,
      `
        query {
          favorite {
            ...MovieCode
            ... on Book {
              shelf
              reviews { book { shelf } }
            }
          }
        }
        fragment MovieCode on Movie { code }
      `,
    );
    expect(named.result.errors).toBeUndefined();
    expect(named.result.data).toEqual({
      favorite: {
        shelf: 'shelf of C1',
        reviews: [{ book: { shelf: 'shelf of C1' } }],
      },
    });
    expect(named.calls).toHaveLength(3);
  });

  it('keeps shelf data and request counts when only the root book or only the nested book is selected', async () => {
    const schemas = favoriteSchemas();
    const rootOnly = await executeCounted(schemas, `{ favorite { ... on Book { shelf } } }`);
    expect(rootOnly.result.errors).toBeUndefined();
    expect(rootOnly.result.data).toEqual({
      favorite: { shelf: 'shelf of 978-0441172719' },
    });
    expect(rootOnly.calls).toHaveLength(3);

    const nestedOnly = await executeCounted(
      schemas,
      `{ favorite { ... on Book { reviews { book { shelf } } } } }`,
    );
    expect(nestedOnly.result.errors).toBeUndefined();
    expect(nestedOnly.result.data).toEqual({
      favorite: { reviews: [{ book: { shelf: 'shelf of 978-0441172719' } }] },
    });
    expect(nestedOnly.calls).toHaveLength(3);
  });

  it('loads price and weight before ship when the root book and a review book are the same entity', async () => {
    const { result, calls } = await executeCounted(
      shipSchemas(),
      `{ book { ship reviews { book { ship } } } }`,
    );
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      book: {
        ship: 'ship-10-2',
        reviews: [{ book: { ship: 'ship-10-2' } }],
      },
    });
    expect(calls).toHaveLength(3);
  });

  it('keeps ship data and request counts when only the root book or only the nested book is selected', async () => {
    const schemas = shipSchemas();
    const rootOnly = await executeCounted(schemas, `{ book { ship } }`);
    expect(rootOnly.result.errors).toBeUndefined();
    expect(rootOnly.result.data).toEqual({ book: { ship: 'ship-10-2' } });
    expect(rootOnly.calls).toHaveLength(3);

    const nestedOnly = await executeCounted(schemas, `{ book { reviews { book { ship } } } }`);
    expect(nestedOnly.result.errors).toBeUndefined();
    expect(nestedOnly.result.data).toEqual({
      book: { reviews: [{ book: { ship: 'ship-10-2' } }] },
    });
    expect(nestedOnly.calls).toHaveLength(3);
  });

  it('does not treat isbn on a grouped sibling root field as a Book requires input', async () => {
    const { result } = await executeCounted(
      groupedSiblingSchemas(),
      `{ book { shelf reviews { book { shelf } } } other { isbn } }`,
    );
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      book: {
        shelf: 'shelf of 978-0441172719',
        reviews: [{ book: { shelf: 'shelf of 978-0441172719' } }],
      },
      other: { isbn: 'other-isbn' },
    });
  });

  it('waits for nested maker name before shelf when the root fetch only has maker id', async () => {
    const { result } = await executeCounted(
      nestedMakerSchemas(),
      `{ book { maker { id } shelf reviews { book { shelf } } } }`,
    );
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      book: {
        maker: { id: 'm1' },
        shelf: 'shelf of Ada',
        reviews: [{ book: { shelf: 'shelf of Ada' } }],
      },
    });
  });

  it('does not skip a Person requires fragment when maker is an abstract type', async () => {
    const { result } = await executeCounted(
      abstractMakerSchemas(),
      `{
        book {
          maker { ... on Person { id name } }
          shelf
          reviews {
            book {
              maker { ... on Person { id name } }
              shelf
            }
          }
        }
      }`,
    );
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      book: {
        maker: { id: 'm1', name: 'Paul' },
        shelf: 'shelf of Paul',
        reviews: [
          {
            book: {
              maker: { id: 'm1', name: 'Paul' },
              shelf: 'shelf of Paul',
            },
          },
        ],
      },
    });
  });

  it('loads nested maker name before shelf when the book root is aliased', async () => {
    const { result } = await executeCounted(
      nestedMakerSchemas(),
      `{ other: book { maker { id } shelf reviews { book { shelf } } } }`,
    );
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      other: {
        maker: { id: 'm1' },
        shelf: 'shelf of Ada',
        reviews: [{ book: { shelf: 'shelf of Ada' } }],
      },
    });
  });

  it('matches an aliased book root by response key when checking nested requires inputs', async () => {
    const { result } = await executeCounted(
      nestedMakerSchemas(),
      `{
        book: other { maker { name } }
        other: book { shelf reviews { book { shelf } } }
      }`,
    );
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      book: { maker: { name: 'OtherAda' } },
      other: {
        shelf: 'shelf of Ada',
        reviews: [{ book: { shelf: 'shelf of Ada' } }],
      },
    });
  });

  it('does not treat a grouped sibling maker name as covering book shelf requires', async () => {
    const schemas = nestedMakerSchemas();
    const withoutOther = await executeCounted(
      schemas,
      `{ book { maker { id } shelf reviews { book { shelf } } } }`,
    );
    expect(withoutOther.result.errors).toBeUndefined();
    expect(withoutOther.result.data).toEqual({
      book: {
        maker: { id: 'm1' },
        shelf: 'shelf of Ada',
        reviews: [{ book: { shelf: 'shelf of Ada' } }],
      },
    });

    const withOther = await executeCounted(
      schemas,
      `{
        book { maker { id } shelf reviews { book { shelf } } }
        other { maker { name } }
      }`,
    );
    expect(withOther.result.errors).toBeUndefined();
    expect(withOther.result.data).toEqual({
      book: {
        maker: { id: 'm1' },
        shelf: 'shelf of Ada',
        reviews: [{ book: { shelf: 'shelf of Ada' } }],
      },
      other: { maker: { name: 'OtherAda' } },
    });
  });

  it('does not treat maker name on one root producer as covering another root path', async () => {
    const { result, calls } = await executeCounted(
      splitRootMakerSchemas(),
      `{
        book { maker { id } shelf reviews { book { shelf } } }
        book2 { maker { name } shelf reviews { book { shelf } } }
      }`,
    );
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      book: {
        maker: { id: 'm1' },
        shelf: 'shelf of Ada',
        reviews: [{ book: { shelf: 'shelf of Ada' } }],
      },
      book2: {
        maker: { name: 'Bea' },
        shelf: 'shelf of Bea',
        reviews: [{ book: { shelf: 'shelf of Bea' } }],
      },
    });
    const catalogAt = calls.indexOf('catalog');
    const shelvesAt = calls.indexOf('shelves');
    expect(catalogAt).toBeGreaterThanOrEqual(0);
    expect(shelvesAt).toBeGreaterThan(catalogAt);
  });
});
