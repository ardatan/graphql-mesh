import { execute, parse } from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { federationToStitchingSDL, stitchingDirectives } from '@graphql-tools/stitching-directives';
import { stitchSchemas } from '../src/index.js';

/**
 * Mirrors schema-stitching examples/federation-to-stitching-sdl:
 * Product.acceptsNewReviews @requires(fields: "unitsInStock") must not resolve
 * on a User `_entities` node. Reviews should see product { upc } first; a later
 * Product merge node supplies { upc, unitsInStock } for the computed field.
 */
describe('federation @requires deferral across shared _entities', () => {
  const { stitchingDirectivesTransformer } = stitchingDirectives();

  const products = [
    { upc: '1', name: 'iPhone', unitsInStock: 7 },
    { upc: '2', name: 'Apple Watch', unitsInStock: 0 },
  ];
  const reviews = [
    { id: '1', userId: '1', productUpc: '1', body: 'Love it!' },
    { id: '2', userId: '1', productUpc: '2', body: 'Too expensive.' },
  ];
  const users = [{ id: '1', username: '@ada' }];

  function resolveEntities(
    representations: Array<Record<string, any>>,
    byTypename: Record<string, (ref: Record<string, any>) => any>,
  ) {
    return representations.map(ref => {
      const resolve = byTypename[ref.__typename];
      return resolve ? resolve(ref) : ref;
    });
  }

  function buildFederationSubschema(
    typeDefs: string,
    resolvers: Record<string, any>,
    entityResolvers: Record<string, (ref: Record<string, any>) => any>,
  ) {
    const sdl = federationToStitchingSDL(typeDefs);
    return {
      schema: makeExecutableSchema({
        typeDefs: sdl,
        resolvers: {
          ...resolvers,
          Query: {
            ...resolvers.Query,
            _entities: (_: unknown, { representations }: { representations: any[] }) =>
              resolveEntities(representations, entityResolvers),
          },
        },
      }),
    };
  }

  const productsSubschema = buildFederationSubschema(
    /* GraphQL */ `
      type Product @key(fields: "upc") {
        upc: ID!
        name: String
        unitsInStock: Int
      }
      type Query {
        product(upc: ID!): Product
      }
    `,
    {
      Query: {
        product: (_: unknown, { upc }: { upc: string }) => products.find(p => p.upc === upc),
      },
    },
    {
      Product: ref => {
        const found = products.find(p => p.upc === ref.upc);
        return found ? { ...ref, ...found } : ref;
      },
    },
  );

  const reviewsSeenParents: Array<Record<string, unknown>> = [];
  const reviewsSubschema = buildFederationSubschema(
    /* GraphQL */ `
      type Review @key(fields: "id") {
        id: ID!
        body: String!
        author: User
        product: Product
      }
      extend type User @key(fields: "id") {
        id: ID! @external
        reviews: [Review]
      }
      extend type Product @key(fields: "upc") {
        acceptsNewReviews: Boolean @requires(fields: "unitsInStock")
        upc: ID! @external
        unitsInStock: Int @external
        tag: String
      }
      type Query {
        review(id: ID!): Review
      }
    `,
    {
      Review: {
        author: (review: { userId: string }) => ({ __typename: 'User', id: review.userId }),
        product: (review: { productUpc: string }) => ({
          __typename: 'Product',
          upc: review.productUpc,
        }),
      },
      Product: {
        tag: (product: { upc?: string }) => `label-${product.upc ?? '?'}`,
        acceptsNewReviews: (product: { unitsInStock?: number }) => {
          reviewsSeenParents.push({ ...product });
          return (product.unitsInStock ?? 0) > 0;
        },
      },
      User: {
        reviews: (user: { id: string }) => reviews.filter(r => r.userId === user.id),
      },
      Query: {
        review: (_: unknown, { id }: { id: string }) => reviews.find(r => r.id === id),
      },
    },
    {
      Review: ref => reviews.find(r => r.id === ref.id) ?? ref,
      User: ref => {
        const found = users.find(u => u.id === ref.id);
        return found ? { ...ref, ...found } : ref;
      },
      Product: ref => {
        reviewsSeenParents.push({ ...ref });
        return ref;
      },
    },
  );

  const accountsSubschema = buildFederationSubschema(
    /* GraphQL */ `
      type User @key(fields: "id") {
        id: ID!
        username: String
      }
      type Query {
        user(id: ID!): User
      }
    `,
    {
      Query: {
        user: (_: unknown, { id }: { id: string }) => users.find(u => u.id === id),
      },
    },
    {
      User: ref => users.find(u => u.id === ref.id) ?? ref,
    },
  );

  const schema = stitchSchemas({
    subschemaConfigTransforms: [stitchingDirectivesTransformer],
    subschemas: [accountsSubschema, productsSubschema, reviewsSubschema],
  });

  beforeEach(() => {
    reviewsSeenParents.length = 0;
  });

  it('resolves acceptsNewReviews only after unitsInStock is on the Product representation', async () => {
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query {
          user(id: "1") {
            username
            reviews {
              body
              product {
                upc
                name
                acceptsNewReviews
              }
            }
          }
        }
      `),
    });

    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      user: {
        username: '@ada',
        reviews: [
          {
            body: 'Love it!',
            product: {
              upc: '1',
              name: 'iPhone',
              acceptsNewReviews: true,
            },
          },
          {
            body: 'Too expensive.',
            product: {
              upc: '2',
              name: 'Apple Watch',
              acceptsNewReviews: false,
            },
          },
        ],
      },
    });

    // acceptsNewReviews must see unitsInStock on the Product representation
    // (Product `_entities` node), not a bare `{ upc }` from a User node.
    const acceptsParents = reviewsSeenParents.filter(
      p => p.upc != null && Object.prototype.hasOwnProperty.call(p, 'unitsInStock'),
    );
    expect(acceptsParents.length).toBeGreaterThanOrEqual(2);
    expect(acceptsParents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ upc: '1', unitsInStock: 7 }),
        expect.objectContaining({ upc: '2', unitsInStock: 0 }),
      ]),
    );
  });

  it('keeps Product merge keys when only acceptsNewReviews is selected under reviews', async () => {
    reviewsSeenParents.length = 0;
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query {
          user(id: "1") {
            reviews {
              product {
                acceptsNewReviews
              }
            }
          }
        }
      `),
    });

    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      user: {
        reviews: [
          { product: { acceptsNewReviews: true } },
          { product: { acceptsNewReviews: false } },
        ],
      },
    });
    const acceptsParents = reviewsSeenParents.filter(
      p => p.upc != null && Object.prototype.hasOwnProperty.call(p, 'unitsInStock'),
    );
    expect(acceptsParents.length).toBeGreaterThanOrEqual(2);
  });

  it('keeps real Product upc when the client aliases upc onto another field', async () => {
    reviewsSeenParents.length = 0;
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query {
          user(id: "1") {
            reviews {
              product {
                upc: tag
                acceptsNewReviews
              }
            }
          }
        }
      `),
    });

    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      user: {
        reviews: [
          { product: { upc: 'label-1', acceptsNewReviews: true } },
          { product: { upc: 'label-2', acceptsNewReviews: false } },
        ],
      },
    });
    // Follow-up must use identity upc (1/2), not the aliased tag labels.
    const acceptsParents = reviewsSeenParents.filter(
      p => p.upc != null && Object.prototype.hasOwnProperty.call(p, 'unitsInStock'),
    );
    expect(acceptsParents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ upc: '1', unitsInStock: 7 }),
        expect.objectContaining({ upc: '2', unitsInStock: 0 }),
      ]),
    );
  });

  it.each([
    ['the key', 'upc'],
    ['a @requires input', 'unitsInStock'],
  ])('returns a field of another subgraph that takes the name of %s', async (_, alias) => {
    const result = await execute({
      schema,
      document: parse(`{ review(id: "1") { product { ${alias}: name acceptsNewReviews } } }`),
    });

    expect(result).toEqual({
      data: { review: { product: { [alias]: 'iPhone', acceptsNewReviews: true } } },
    });
  });

  it('does not treat a client __stitch_key_* alias as the injected Product key', async () => {
    reviewsSeenParents.length = 0;
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query {
          user(id: "1") {
            reviews {
              product {
                __stitch_key_upc_0: tag
                acceptsNewReviews
              }
            }
          }
        }
      `),
    });

    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      user: {
        reviews: [
          { product: { __stitch_key_upc_0: 'label-1', acceptsNewReviews: true } },
          { product: { __stitch_key_upc_0: 'label-2', acceptsNewReviews: false } },
        ],
      },
    });
    // Planner still injects real upc; client alias must not replace it.
    const acceptsParents = reviewsSeenParents.filter(
      p => p.upc != null && Object.prototype.hasOwnProperty.call(p, 'unitsInStock'),
    );
    expect(acceptsParents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ upc: '1', unitsInStock: 7 }),
        expect.objectContaining({ upc: '2', unitsInStock: 0 }),
      ]),
    );
  });
});
