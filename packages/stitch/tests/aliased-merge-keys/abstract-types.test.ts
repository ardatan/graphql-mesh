import { graphql } from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { stitchSchemas } from '../../src/stitchSchemas.js';

const media = makeExecutableSchema({
  typeDefs: /* GraphQL */ `
    type Query {
      media: Media!
      shelf: Shelf!
    }
    type Shelf {
      media: Media!
    }
    interface Media {
      id: ID!
    }
    type Book implements Media {
      id: ID!
      title: ID!
    }
  `,
  resolvers: {
    Query: {
      media: () => ({ __typename: 'Book', id: 'b1', title: 't1' }),
      shelf: () => ({ media: { __typename: 'Book', id: 'b1', title: 't1' } }),
    },
  },
});

const ratings = makeExecutableSchema({
  typeDefs: /* GraphQL */ `
    type Query {
      books(ids: [ID!]!): [Book!]!
    }
    type Book {
      id: ID!
      rating: Int
    }
  `,
  resolvers: {
    Query: {
      books: (root, { ids }) => ids.map((id: string) => ({ id, rating: id === 'b1' ? 4 : 1 })),
    },
  },
});

const schema = stitchSchemas({
  subschemas: [
    { schema: media },
    {
      schema: ratings,
      merge: {
        Book: {
          selectionSet: '{ id bookKey: id }',
          fieldName: 'books',
          key: ({ bookKey }) => bookKey,
          argsFromKeys: ids => ({ ids }),
        },
      },
    },
  ],
});

describe('aliased merge keys on interfaces', () => {
  it('loads a field of a concrete type under an interface root', async () => {
    const { data, errors } = await graphql({
      schema,
      source: '{ media { id ... on Book { bookKey: title rating } } }',
    });
    expect(errors).toBeUndefined();
    expect(data).toEqual({ media: { id: 'b1', bookKey: 't1', rating: 4 } });
  });

  it('loads a field of a concrete type under a nested interface', async () => {
    const { data, errors } = await graphql({
      schema,
      source: '{ shelf { media { ... on Book { rating } } } }',
    });
    expect(errors).toBeUndefined();
    expect(data).toEqual({ shelf: { media: { rating: 4 } } });
  });

  it('keeps shared response names apart under an interface parent', async () => {
    const catalog = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          container: Container
        }
        interface Container {
          product: Product
        }
        type Box implements Container {
          product: Product
        }
        type Product {
          id: ID!
          sku: ID!
        }
      `,
      resolvers: {
        Query: {
          container: () => ({ __typename: 'Box', product: { id: 'id1', sku: 'sku1' } }),
        },
        Container: {
          __resolveType: () => 'Box',
        },
      },
    });
    const byId = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          products(ids: [ID!]!): [Product]
        }
        type Product {
          id: ID!
          byIdValue: String
        }
      `,
      resolvers: {
        Query: { products: (_: unknown, { ids }: { ids: string[] }) => ids.map(id => ({ id })) },
        Product: { byIdValue: (product: { id: string }) => product.id },
      },
    });
    const bySku = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          productsBySku(ids: [ID!]!): [Product]
        }
        type Product {
          id: ID!
          bySkuValue: String
        }
      `,
      resolvers: {
        Query: {
          productsBySku: (_: unknown, { ids }: { ids: string[] }) => ids.map(id => ({ id })),
        },
        Product: { bySkuValue: (product: { id: string }) => product.id },
      },
    });
    const shared = stitchSchemas({
      subschemas: [
        { schema: catalog },
        {
          schema: byId,
          merge: {
            Product: {
              selectionSet: '{ id }',
              fieldName: 'products',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly unknown[]) => ({ ids }),
            },
          },
        },
        {
          schema: bySku,
          merge: {
            Product: {
              selectionSet: '{ id: sku }',
              fieldName: 'productsBySku',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly unknown[]) => ({ ids }),
            },
          },
        },
      ],
    });
    const iface = await graphql({
      schema: shared,
      source: '{ container { product { byIdValue bySkuValue } } }',
    });
    const fragment = await graphql({
      schema: shared,
      source: '{ container { ... on Box { product { byIdValue bySkuValue } } } }',
    });
    expect(iface.errors).toBeUndefined();
    expect(fragment.errors).toBeUndefined();
    expect(iface.data).toEqual({
      container: { product: { byIdValue: 'id1', bySkuValue: 'sku1' } },
    });
    expect(fragment.data).toEqual({
      container: { product: { byIdValue: 'id1', bySkuValue: 'sku1' } },
    });
  });
});
