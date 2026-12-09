import { createServer } from 'http';
import { parse } from 'graphql';
import { createYoga } from 'graphql-yoga';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { Opts } from '@e2e/opts';

const port = Opts(process.argv).getServicePort('reviews');

const reviewsBySku = new Map<string, string[]>([
  ['ABC', ['Great-ABC-v1']],
  ['XYZ', ['Solid-XYZ-v1']],
]);

createServer(
  createYoga({
    schema: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.12", import: ["@key", "@cacheTag"])

          type Query {
            _reviewsHealth: Boolean
          }

          type Mutation {
            bumpReview(sku: String!, body: String!): Product
          }

          type Product
            @key(fields: "sku")
            @cacheTag(format: "product-{$key.sku}")
            @cacheTag(format: "reviews-{$key.sku}") {
            sku: String!
            reviews: [String!]!
          }
        `),
        resolvers: {
          Query: {
            _reviewsHealth: () => true,
          },
          Mutation: {
            bumpReview(_: unknown, { sku, body }: { sku: string; body: string }) {
              reviewsBySku.set(sku, [body]);
              return { __typename: 'Product', sku };
            },
          },
          Product: {
            __resolveReference(ref: { sku: string }) {
              return { __typename: 'Product', sku: ref.sku };
            },
            reviews(product: { sku: string }) {
              return reviewsBySku.get(product.sku) ?? [];
            },
          },
        },
      },
    ]),
  }),
).listen({ port }, () => {
  console.log(`Reviews subgraph running at http://localhost:${port}/graphql`);
});
