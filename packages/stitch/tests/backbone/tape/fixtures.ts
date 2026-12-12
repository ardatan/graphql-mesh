import { parse } from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { stitchSchemas } from '../../../src/stitchSchemas';

/** One-subgraph stitched schema with a single root list field (tape root path). */
export async function makeProductsOnlySchema() {
  const products = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Product {
        upc: String!
        name: String
        price: Int
      }
      type Query {
        topProducts(first: Int = 2): [Product]
      }
    `,
    resolvers: {
      Query: {
        topProducts: (_: unknown, args: { first?: number }) =>
          [
            { upc: '1', name: 'Table', price: 899 },
            { upc: '2', name: 'Couch', price: 1299 },
            { upc: '3', name: 'Chair', price: 54 },
          ].slice(0, args.first ?? 2),
      },
    },
  });

  const schema = stitchSchemas({
    subschemas: [
      {
        schema: products,
        executor: createDefaultExecutor(products),
      },
    ],
  });

  const document = parse(
    /* GraphQL */ `
      query {
        topProducts {
          upc
          name
          price
        }
      }
    `,
    { noLocation: true },
  );

  const expected = {
    data: {
      topProducts: [
        { upc: '1', name: 'Table', price: 899 },
        { upc: '2', name: 'Couch', price: 1299 },
      ],
    },
  };

  return { schema, document, expected };
}
