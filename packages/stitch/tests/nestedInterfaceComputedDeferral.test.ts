import { execute, parse, print, type DocumentNode } from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { stitchingDirectives } from '@graphql-tools/stitching-directives';
import { stitchSchemas } from '../src/index.js';

/**
 * Nested Review.product returns interface Product under a User entity merge node.
 * Book.price is @computed (needs weight from the books subschema); Toy.price is
 * ordinary and Toy is not merged. Bare price under the Review selection on the
 * User node must become `... on Toy { price }` so Toy still resolves while
 * Book.price waits for weight + the reviews Book merge node.
 */
describe('nested interface computed deferral', () => {
  const { allStitchingDirectivesTypeDefs, stitchingDirectivesTransformer } = stitchingDirectives();

  const users = [{ id: 'u1', username: '@ada' }];
  const books = [{ upc: 'b1', weight: 10 }];
  const toys = [{ upc: 't1', price: 5 }];
  const reviews = [
    { id: '1', userId: 'u1', productUpc: 'b1', productKind: 'Book' },
    { id: '2', userId: 'u1', productUpc: 't1', productKind: 'Toy' },
  ];

  const booksWeightMergeCalls: string[][] = [];
  const reviewsBookMergeCalls: Array<Array<{ upc?: string; weight?: number }>> = [];
  const reviewsUserNodeDocuments: string[] = [];

  const accountsSchema = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      ${allStitchingDirectivesTypeDefs}
      type User @key(selectionSet: "{ id }") {
        id: ID!
        username: String
      }
      type Query {
        user(id: ID!): User
        _users(ids: [ID!]!): [User]! @merge(keyField: "id")
      }
    `,
    resolvers: {
      Query: {
        user: (_: unknown, { id }: { id: string }) => users.find(u => u.id === id),
        _users: (_: unknown, { ids }: { ids: string[] }) =>
          ids.map(id => users.find(u => u.id === id) ?? null),
      },
    },
  });

  const booksSchema = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      ${allStitchingDirectivesTypeDefs}
      type Book @key(selectionSet: "{ upc }") {
        upc: String!
        weight: Int
      }
      type Query {
        _bookByUpc(keys: [String!]!): [Book]! @merge(keyField: "upc")
      }
    `,
    resolvers: {
      Query: {
        _bookByUpc: (_: unknown, { keys }: { keys: string[] }) => {
          booksWeightMergeCalls.push([...keys]);
          return keys.map(upc => {
            const found = books.find(b => b.upc === upc);
            return found ? { __typename: 'Book', ...found } : null;
          });
        },
      },
    },
  });

  const reviewsSchema = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      ${allStitchingDirectivesTypeDefs}
      scalar _Key
      interface Product {
        upc: String!
        price: Int
      }
      type Book implements Product @key(selectionSet: "{ upc }") {
        upc: String!
        price: Int @computed(selectionSet: "{ weight }")
      }
      type Toy implements Product {
        upc: String!
        price: Int
      }
      type Review @key(selectionSet: "{ id }") {
        id: ID!
        body: String
        product: Product
      }
      type User @key(selectionSet: "{ id }") {
        id: ID!
        reviews: [Review]
      }
      type Query {
        _users(ids: [ID!]!): [User]! @merge(keyField: "id")
        _reviews(ids: [ID!]!): [Review]! @merge(keyField: "id")
        _books(keys: [_Key!]!): [Book]! @merge
      }
    `,
    resolvers: {
      Book: {
        price: (book: { weight?: number }) => (book.weight == null ? null : book.weight * 2),
      },
      Review: {
        body: (review: { id: string }) => `review-${review.id}`,
        product: (review: { productUpc: string; productKind: string }) => {
          if (review.productKind === 'Book') {
            return { __typename: 'Book', upc: review.productUpc };
          }
          const found = toys.find(t => t.upc === review.productUpc);
          return found ? { __typename: 'Toy', ...found } : null;
        },
      },
      User: {
        reviews: (user: { id: string }) => reviews.filter(r => r.userId === user.id),
      },
      Query: {
        _users: (_: unknown, { ids }: { ids: string[] }) =>
          ids.map(id => ({ __typename: 'User', id })),
        _reviews: (_: unknown, { ids }: { ids: string[] }) =>
          ids.map(id => reviews.find(r => r.id === id) ?? null),
        _books: (_: unknown, { keys }: { keys: Array<{ upc: string; weight?: number }> }) => {
          reviewsBookMergeCalls.push(keys.map(k => ({ upc: k.upc, weight: k.weight })));
          return keys.map(key => ({ __typename: 'Book', ...key }));
        },
      },
    },
  });

  const accountsExecutor = createDefaultExecutor(accountsSchema);
  const booksExecutor = createDefaultExecutor(booksSchema);
  const reviewsExecutor = createDefaultExecutor(reviewsSchema);

  const schema = stitchSchemas({
    subschemaConfigTransforms: [stitchingDirectivesTransformer],
    subschemas: [
      { schema: accountsSchema, executor: accountsExecutor },
      { schema: booksSchema, executor: booksExecutor },
      {
        schema: reviewsSchema,
        executor: async request => {
          const printed = print(request.document as DocumentNode);
          if (printed.includes('_users') && printed.includes('product')) {
            reviewsUserNodeDocuments.push(printed);
          }
          return reviewsExecutor(request);
        },
      },
    ],
  });

  beforeEach(() => {
    booksWeightMergeCalls.length = 0;
    reviewsBookMergeCalls.length = 0;
    reviewsUserNodeDocuments.length = 0;
  });

  it('keeps non-computed concrete interface fields while deferring computed ones across a Book merge node', async () => {
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query {
          user(id: "u1") {
            username
            reviews {
              id
              product {
                upc
                price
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
            id: '1',
            product: { upc: 'b1', price: 20 },
          },
          {
            id: '2',
            product: { upc: 't1', price: 5 },
          },
        ],
      },
    });

    // User entity node into reviews: Toy.price stays under a type condition;
    // bare / Book price must not be selected before weight is available.
    expect(reviewsUserNodeDocuments.length).toBeGreaterThan(0);
    const userNode = reviewsUserNodeDocuments[0]!;
    expect(userNode).toMatch(/on Toy\s*\{[\s\S]*\bprice\b/);
    // price must not appear outside the Toy type condition on this node
    expect(userNode.replace(/\.\.\.\s*on\s+Toy\s*\{[\s\S]*?\}/g, '')).not.toMatch(/\bprice\b/);

    expect(booksWeightMergeCalls.length).toBeGreaterThanOrEqual(1);
    expect(booksWeightMergeCalls.every(call => call.includes('b1'))).toBe(true);
    expect(reviewsBookMergeCalls).toEqual([[{ upc: 'b1', weight: 10 }]]);
  });

  it('still injects Product.upc when the client only puts upc under ... on Toy', async () => {
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query {
          user(id: "u1") {
            reviews {
              product {
                price
                ... on Toy {
                  upc
                }
              }
            }
          }
        }
      `),
    });

    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      user: {
        reviews: [{ product: { price: 20 } }, { product: { price: 5, upc: 't1' } }],
      },
    });

    expect(reviewsUserNodeDocuments.length).toBeGreaterThan(0);
    const userNode = reviewsUserNodeDocuments[0]!;
    // Toy.price stays type-conditioned; parent-level upc must still be present
    // so Book's follow-up node has identity (Toy-only upc is not enough).
    expect(userNode).toMatch(/on Toy\s*\{[\s\S]*\bprice\b/);
    expect(userNode).toMatch(/\bupc\b/);
    expect(reviewsBookMergeCalls).toEqual([[{ upc: 'b1', weight: 10 }]]);
  });
});
