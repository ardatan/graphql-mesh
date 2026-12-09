import { createServer } from 'http';
import { parse } from 'graphql';
import { createYoga } from 'graphql-yoga';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { Opts } from '@e2e/opts';

/**
 * Owns User + Currency. Cross-subgraph @context consumers live in transactions.
 */
const port = Opts(process.argv).getServicePort('accounts');

const users = [
  { id: 'u1', isoCode: 'USD' },
  { id: 'u2', isoCode: 'EUR' },
  // Missing currency: @fromContext should pass null into the consumer subgraph.
  { id: 'u3', isoCode: null as string | null },
];

createServer(
  createYoga({
    schema: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.8", import: ["@key", "@shareable"])

          type Query {
            users: [User]
            user(id: ID!): User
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
            user(_: unknown, { id }: { id: string }) {
              const match = users.find(u => u.id === id);
              return match ? { __typename: 'User', id: match.id } : null;
            },
          },
          User: {
            __resolveReference(ref: { id: string }) {
              const user = users.find(u => u.id === ref.id);
              return user ? { __typename: 'User', id: user.id } : null;
            },
            userCurrency(user: { id: string }) {
              const match = users.find(u => u.id === user.id);
              if (!match || match.isoCode == null) {
                return null;
              }
              return {
                id: `c-${user.id}`,
                isoCode: match.isoCode,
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
