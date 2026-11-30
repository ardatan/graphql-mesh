import { createServer } from 'http';
import { parse } from 'graphql';
import { createYoga } from 'graphql-yoga';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { Opts } from '@e2e/opts';

/**
 * Apollo use-contexts scenario #4 — subgraph that owns User + Currency.
 * https://www.apollographql.com/docs/graphos/schema-design/federated-schemas/entities/use-contexts
 */
const port = Opts(process.argv).getServicePort('accounts');

const users = [
  { id: 'u1', isoCode: 'USD' },
  { id: 'u2', isoCode: 'EUR' },
];

createServer(
  createYoga({
    schema: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.8"
              import: ["@key", "@shareable"]
            )

          type Query {
            users: [User]
          }

          type Currency @shareable {
            id: ID!
            isoCode: String
          }

          type User @key(fields: "id") {
            id: ID!
            userCurrency: Currency
          }
        `),
        resolvers: {
          Query: {
            users() {
              return users.map(u => ({ __typename: 'User', id: u.id }));
            },
          },
          User: {
            __resolveReference(ref: { id: string }) {
              const user = users.find(u => u.id === ref.id);
              return user ? { __typename: 'User', id: user.id } : null;
            },
            userCurrency(user: { id: string }) {
              const match = users.find(u => u.id === user.id);
              return {
                id: `c-${user.id}`,
                isoCode: match?.isoCode ?? null,
              };
            },
          },
        },
      },
    ]),
  }),
).listen({ port }, () => {
  console.log(`Accounts subgraph running at http://localhost:${port}/graphql`);
});
