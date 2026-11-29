import { graphql } from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { assertSome } from '@graphql-tools/utils';
import { stitchSchemas } from '../src/stitchSchemas.js';

describe('merge on multiple keys', () => {
  const vendorKeysSeen: Array<Array<{ id?: string; upc?: string }>> = [];

  const catalogSchema = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Product {
        upc: ID!
        name: String
      }
      type Query {
        productsByUpc(upcs: [ID!]!): [Product]!
      }
    `,
    resolvers: {
      Query: {
        productsByUpc: (_root, { upcs }: { upcs: string[] }) =>
          upcs.map(upc => (upc === '1' ? { upc: '1', name: 'Table' } : null)).filter(Boolean),
      },
    },
  });

  const vendorSchema = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Product {
        id: ID!
        upc: ID!
        price: Int
      }
      input ProductKey {
        id: ID
        upc: ID
      }
      type Query {
        productsByKey(keys: [ProductKey!]!): [Product]!
      }
    `,
    resolvers: {
      Query: {
        productsByKey: (_root, { keys }: { keys: Array<{ id?: string; upc?: string }> }) => {
          vendorKeysSeen.push(keys);
          return keys.map(key => {
            if (key.upc === '1' || key.id === '101') {
              return { id: '101', upc: '1', price: 879 };
            }
            return null;
          });
        },
      },
    },
  });

  const reviewsSchema = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Product {
        id: ID!
        reviews: [String]
      }
      type Query {
        productsById(ids: [ID!]!): [Product]!
      }
    `,
    resolvers: {
      Query: {
        productsById: (_root, { ids }: { ids: string[] }) =>
          ids.map(id => (id === '101' ? { id: '101', reviews: ['works!'] } : null)),
      },
    },
  });

  const gatewaySchema = stitchSchemas({
    subschemas: [
      {
        schema: catalogSchema,
        merge: {
          Product: {
            selectionSet: '{ upc }',
            fieldName: 'productsByUpc',
            key: ({ upc }) => upc,
            argsFromKeys: upcs => ({ upcs }),
          },
        },
      },
      {
        schema: vendorSchema,
        merge: {
          Product: {
            entryPoints: [
              {
                selectionSet: '{ upc }',
                fieldName: 'productsByKey',
                key: ({ upc }) => ({ upc }),
                argsFromKeys: keys => ({ keys }),
              },
              {
                selectionSet: '{ id }',
                fieldName: 'productsByKey',
                key: ({ id }) => ({ id }),
                argsFromKeys: keys => ({ keys }),
              },
            ],
          },
        },
      },
      {
        schema: reviewsSchema,
        merge: {
          Product: {
            selectionSet: '{ id }',
            fieldName: 'productsById',
            key: ({ id }) => id,
            argsFromKeys: ids => ({ ids }),
          },
        },
      },
    ],
  });

  const result = [
    {
      id: '101',
      upc: '1',
      name: 'Table',
      price: 879,
      reviews: ['works!'],
    },
  ];

  beforeEach(() => {
    vendorKeysSeen.length = 0;
  });

  test('works from middle join outward', async () => {
    const { data } = await graphql({
      schema: gatewaySchema,
      source: /* GraphQL */ `
        query {
          productsByKey(keys: [{ id: "101" }]) {
            id
            upc
            name
            price
            reviews
          }
        }
      `,
    });
    assertSome(data);
    expect(data['productsByKey']).toEqual(result);
  });

  test('works from upc -> join -> id', async () => {
    const { data } = await graphql({
      schema: gatewaySchema,
      source: /* GraphQL */ `
        query {
          productsByUpc(upcs: ["1"]) {
            id
            upc
            name
            price
            reviews
          }
        }
      `,
    });
    assertSome(data);
    expect(data['productsByUpc']).toEqual(result);
    // Catalog route joins vendor by UPC key.
    expect(vendorKeysSeen.some(keys => keys.some(k => k.upc === '1'))).toBe(true);
  });

  test('works from id -> join -> upc', async () => {
    const { data } = await graphql({
      schema: gatewaySchema,
      source: /* GraphQL */ `
        query {
          productsById(ids: ["101"]) {
            id
            upc
            name
            price
            reviews
          }
        }
      `,
    });
    assertSome(data);
    expect(data['productsById']).toEqual(result);
    // Reviews route joins vendor by ID key.
    expect(vendorKeysSeen.some(keys => keys.some(k => k.id === '101'))).toBe(true);
  });
});
