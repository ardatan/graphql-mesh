import { graphql, print } from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { assertSome } from '@graphql-tools/utils';
import { stitchSchemas } from '../src/stitchSchemas.js';

describe('merged interfaces via concrete type', () => {
  const namedItemSchema = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      interface Placement {
        id: ID!
        name: String!
      }
      type Item implements Placement {
        id: ID!
        name: String!
      }
      type Query {
        itemById(id: ID!): Item
      }
    `,
    resolvers: {
      Query: {
        itemById(_obj, args) {
          return { id: args.id, name: `Item ${args.id}` };
        },
      },
    },
  });

  const indexedItemSchema = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      interface Placement {
        id: ID!
        index: Int!
      }
      type Item implements Placement {
        id: ID!
        index: Int!
      }
      type Query {
        placementById(id: ID!): Placement
      }
    `,
    resolvers: {
      Query: {
        placementById(_obj, args) {
          return { __typename: 'Item', id: args.id, index: Number(args.id) };
        },
      },
    },
  });

  const stitchedSchema = stitchSchemas({
    subschemas: [
      {
        schema: namedItemSchema,
        merge: {
          Item: {
            selectionSet: '{ id }',
            fieldName: 'itemById',
            args: ({ id }) => ({ id }),
          },
        },
      },
      { schema: indexedItemSchema },
    ],
  });

  test('works with selection set key', async () => {
    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        query {
          placement: placementById(id: 23) {
            id
            index
            name
          }
        }
      `,
    });

    assertSome(result.data);
    expect(result.data['placement']).toEqual({
      id: '23',
      index: 23,
      name: 'Item 23',
    });
  });

  test('works without selection set key', async () => {
    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        query {
          placement: placementById(id: 23) {
            index
            name
          }
        }
      `,
    });

    assertSome(result.data);
    expect(result.data['placement']).toEqual({ index: 23, name: 'Item 23' });
  });
});

describe('merged interfaces via abstract type', () => {
  const namedPlacementSchema = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      interface Placement {
        id: ID!
        name: String!
      }
      type Item implements Placement {
        id: ID!
        name: String!
      }
      type Query {
        namedPlacementById(id: ID!): Placement
      }
    `,
    resolvers: {
      Query: {
        namedPlacementById(_obj, args) {
          return { __typename: 'Item', id: args.id, name: `Item ${args.id}` };
        },
      },
    },
  });

  const indexedItemSchema = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      interface Placement {
        id: ID!
        index: Int!
      }
      type Item implements Placement {
        id: ID!
        index: Int!
      }
      type Query {
        placementById(id: ID!): Placement
      }
    `,
    resolvers: {
      Query: {
        placementById(_obj, args) {
          return { __typename: 'Item', id: args.id, index: Number(args.id) };
        },
      },
    },
  });

  const stitchedSchema = stitchSchemas({
    subschemas: [
      {
        schema: namedPlacementSchema,
        merge: {
          Item: {
            selectionSet: '{ id }',
            fieldName: 'namedPlacementById',
            args: ({ id }) => ({ id }),
          },
        },
      },
      { schema: indexedItemSchema },
    ],
  });

  test('works with selection set key', async () => {
    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        query {
          placement: placementById(id: 23) {
            id
            index
            name
          }
        }
      `,
    });

    assertSome(result.data);
    expect(result.data['placement']).toEqual({
      id: '23',
      index: 23,
      name: 'Item 23',
    });
  });

  test('works without selection set key', async () => {
    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        query {
          placement: placementById(id: 23) {
            index
            name
          }
        }
      `,
    });
    assertSome(result.data);
    expect(result.data['placement']).toEqual({ index: 23, name: 'Item 23' });
  });
});

describe('interface fields owned by only one concrete', () => {
  test('keeps ProductDeal scalars and does not repeat the same fragment', async () => {
    const productsData = [
      { id: '1', name: 'iPhone', price: 699.99 },
      { id: '2', name: 'Apple Watch', price: 399.99 },
      { id: '5', name: 'iOS Survival Guide', price: 24.99 },
    ];
    const productsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        interface ProductOffering {
          id: ID!
          name: String!
          price: Float!
        }
        type Product implements ProductOffering {
          id: ID!
          name: String!
          price: Float!
        }
        type Query {
          products(ids: [ID!]!): [Product]!
        }
      `,
      resolvers: {
        Query: {
          products: (_root, { ids }: { ids: string[] }) =>
            ids.map(id => productsData.find(product => product.id === id)),
        },
      },
    });
    const storefrontsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        interface ProductOffering {
          id: ID!
        }
        type Product implements ProductOffering {
          id: ID!
        }
        type ProductDeal implements ProductOffering {
          id: ID!
          name: String!
          price: Float!
          products: [Product]!
        }
        type Storefront {
          id: ID!
          name: String!
          productOfferings: [ProductOffering]!
        }
        type Query {
          storefront(id: ID!): Storefront
        }
      `,
      resolvers: {
        Query: {
          storefront: () => ({ id: '1', name: 'eShoppe' }),
        },
        Storefront: {
          productOfferings: () => [
            { __typename: 'Product', id: '1' },
            {
              __typename: 'ProductDeal',
              id: '1',
              name: 'iPhone + Survival Guide',
              price: 679.99,
              productIds: ['1', '5'],
            },
            { __typename: 'Product', id: '2' },
          ],
        },
        ProductDeal: {
          products: (deal: { productIds: string[] }) => deal.productIds.map(id => ({ id })),
        },
      },
    });
    const storefrontQueries: string[] = [];
    const storefrontExecutor = createDefaultExecutor(storefrontsSchema);
    const stitched = stitchSchemas({
      subschemas: [
        {
          schema: productsSchema,
          batch: true,
          merge: {
            Product: {
              selectionSet: '{ id }',
              fieldName: 'products',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ ids }),
            },
          },
        },
        {
          schema: storefrontsSchema,
          batch: true,
          executor: request => {
            storefrontQueries.push(print(request.document));
            return storefrontExecutor(request);
          },
        },
      ],
    });

    const result = await graphql({
      schema: stitched,
      source: /* GraphQL */ `
        query {
          storefront(id: "1") {
            id
            name
            productOfferings {
              __typename
              id
              name
              price
              ... on ProductDeal {
                products {
                  name
                  price
                }
              }
            }
          }
        }
      `,
    });

    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      storefront: {
        id: '1',
        name: 'eShoppe',
        productOfferings: [
          { __typename: 'Product', id: '1', name: 'iPhone', price: 699.99 },
          {
            __typename: 'ProductDeal',
            id: '1',
            name: 'iPhone + Survival Guide',
            price: 679.99,
            products: [
              { name: 'iPhone', price: 699.99 },
              { name: 'iOS Survival Guide', price: 24.99 },
            ],
          },
          { __typename: 'Product', id: '2', name: 'Apple Watch', price: 399.99 },
        ],
      },
    });
    const storefrontQuery = storefrontQueries.join('\n');
    expect(storefrontQuery.match(/products\s*\{/g)?.length).toBe(1);
    expect(storefrontQuery).toMatch(/\.\.\. on ProductDeal[\s\S]*\bname\b/);
    expect(storefrontQuery).toMatch(/\.\.\. on ProductDeal[\s\S]*\bprice\b/);
  });
});
