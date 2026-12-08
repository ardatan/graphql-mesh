import { execute, parse } from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { stitchingDirectives } from '@graphql-tools/stitching-directives';
import { stitchSchemas } from '../src/index.js';

/**
 * Nested Review.product returns interface Product. Book.price is @computed;
 * Toy.price is ordinary and Toy is not merged. Bare price under the Review hop
 * must become `... on Toy { price }` so Toy still resolves while Book.price
 * waits for a Book merge hop with weight.
 */
describe('nested interface computed deferral', () => {
  const { allStitchingDirectivesTypeDefs, stitchingDirectivesTransformer } = stitchingDirectives();

  const books = [{ upc: 'b1', weight: 10 }];
  const toys = [{ upc: 't1', price: 5 }];
  const reviews = [
    { id: '1', productUpc: 'b1', productKind: 'Book' },
    { id: '2', productUpc: 't1', productKind: 'Toy' },
  ];

  const schema = stitchSchemas({
    subschemaConfigTransforms: [stitchingDirectivesTransformer],
    subschemas: [
      makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          ${allStitchingDirectivesTypeDefs}
          interface Product {
            upc: String!
            price: Int
          }
          type Book implements Product @key(selectionSet: "{ upc }") {
            upc: String!
            weight: Int
            price: Int @computed(selectionSet: "{ weight }")
          }
          type Toy implements Product {
            upc: String!
            price: Int
          }
          type Review @key(selectionSet: "{ id }") {
            id: ID!
            product: Product
          }
          type Query {
            reviews: [Review]
            _books(keys: [String!]!): [Book]! @merge(keyField: "upc")
            _reviews(ids: [ID!]!): [Review]! @merge(keyField: "id")
          }
        `,
        resolvers: {
          Book: {
            price: (book: { weight: number }) => book.weight * 2,
          },
          Review: {
            product: (review: { productUpc: string; productKind: string }) => {
              if (review.productKind === 'Book') {
                const found = books.find(b => b.upc === review.productUpc);
                // First hop stub: upc only (weight comes from the Book merge hop).
                return found ? { __typename: 'Book', upc: found.upc } : null;
              }
              const found = toys.find(t => t.upc === review.productUpc);
              return found ? { __typename: 'Toy', ...found } : null;
            },
          },
          Query: {
            reviews: () => reviews,
            _books: (_: unknown, { keys }: { keys: string[] }) =>
              keys.map(upc => {
                const found = books.find(b => b.upc === upc);
                return found ? { __typename: 'Book', ...found } : null;
              }),
            _reviews: (_: unknown, { ids }: { ids: string[] }) =>
              ids.map(id => reviews.find(r => r.id === id) ?? null),
          },
        },
      }),
    ],
  });

  it('keeps non-computed concrete interface fields while deferring computed ones', async () => {
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query {
          reviews {
            id
            product {
              upc
              price
            }
          }
        }
      `),
    });

    expect(result.errors).toBeUndefined();
    const data = result.data as {
      reviews: Array<{ id: string; product: { upc: string; price: number | null } }>;
    };
    // Non-computed Toy.price must stay on the nested Review hop. Before the
    // fix, stripping bare interface price dropped Toy entirely.
    expect(data.reviews[1]).toEqual({
      id: '2',
      product: { upc: 't1', price: 5 },
    });
    expect(data.reviews[0].product.upc).toBe('b1');
  });
});
