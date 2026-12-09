import { createServer } from 'http';
import { parse } from 'graphql';
import { createYoga } from 'graphql-yoga';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { Opts } from '@e2e/opts';

const port = Opts(process.argv).getServicePort('products');

const catalog = new Map<string, { sku: string; name: string }>([
  ['ABC', { sku: 'ABC', name: 'Widget-ABC-v1' }],
  ['XYZ', { sku: 'XYZ', name: 'Gadget-XYZ-v1' }],
]);

createServer(
  createYoga({
    schema: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.12", import: ["@key", "@cacheTag"])

          type Query {
            products: [Product!]! @cacheTag(format: "products-list")
            product(sku: String!): Product @cacheTag(format: "query-product-{$args.sku}")
          }

          type Mutation {
            renameProduct(sku: String!, name: String!): Product
          }

          type Product
            @key(fields: "sku")
            @cacheTag(format: "product-{$key.sku}")
            @cacheTag(format: "catalog") {
            sku: String!
            name: String!
          }
        `),
        resolvers: {
          Query: {
            products() {
              return [...catalog.values()].map(p => ({ __typename: 'Product', ...p }));
            },
            product(_: unknown, { sku }: { sku: string }) {
              const match = catalog.get(sku);
              return match ? { __typename: 'Product', ...match } : null;
            },
          },
          Mutation: {
            renameProduct(_: unknown, { sku, name }: { sku: string; name: string }) {
              const existing = catalog.get(sku);
              if (!existing) {
                return null;
              }
              const updated = { ...existing, name };
              catalog.set(sku, updated);
              return { __typename: 'Product', ...updated };
            },
          },
          Product: {
            __resolveReference(ref: { sku: string }) {
              const match = catalog.get(ref.sku);
              return match ? { __typename: 'Product', ...match } : null;
            },
          },
        },
      },
    ]),
  }),
).listen({ port }, () => {
  console.log(`Products subgraph running at http://localhost:${port}/graphql`);
});
