import { createServer } from 'node:http';
import { parse } from 'graphql';
import { createYoga } from 'graphql-yoga';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { Opts } from '@e2e/opts';

const port = Opts(process.argv).getServicePort('products');

createServer(
  createYoga({
    schema: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.6"
              import: ["@key", "@composeDirective"]
            )
            @link(
              url: "https://the-guild.dev/mesh/v1.0"
              import: ["@pubsubOperation", "@pubsubPublish"]
            )
            @composeDirective(name: "@pubsubOperation")
            @composeDirective(name: "@pubsubPublish")

          directive @pubsubOperation(
            pubsubTopic: String!
            filterBy: String
            result: String
          ) on FIELD_DEFINITION

          directive @pubsubPublish(pubsubTopic: String!) on FIELD_DEFINITION

          type Query {
            hello: String!
          }
          type Product @key(fields: "id") {
            id: ID!
            name: String!
            description: String
            price: Float!
          }

          type Mutation {
            createProduct(name: String!): Product! @pubsubPublish(pubsubTopic: "product_added")
            updateProduct(id: ID!, name: String!): Product!
              @pubsubPublish(pubsubTopic: "product_updated.{$args.id}")
          }

          type Subscription {
            productAdded: Product! @pubsubOperation(pubsubTopic: "product_added")
            productUpdated(id: ID!): Product!
              @pubsubOperation(pubsubTopic: "product_updated.{$args.id}")
          }
        `),
        resolvers: {
          Query: {
            hello: () => 'world',
          },
          Product: {
            __resolveReference: ref => ({
              id: ref.id,
              name: `Roomba X${ref.id}`,
              description: `Description for ${ref.id}`,
              price: 100,
            }),
          },
          Mutation: {
            createProduct: (_parent, { name }) => ({
              id: String(Math.floor(Math.random() * 1000)),
              name,
              description: `Description for pending`,
              price: 100,
            }),
            updateProduct: (_parent, { id, name }) => ({
              id,
              name,
              description: `Description for ${id}`,
              price: 100,
            }),
          },
        },
      },
    ]),
  }),
).listen(port, () => {
  console.log(`Products subgraph running on http://localhost:${port}/graphql`);
});
