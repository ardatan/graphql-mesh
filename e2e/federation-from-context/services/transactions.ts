import { createServer } from 'http';
import { parse } from 'graphql';
import { createYoga } from 'graphql-yoga';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { Opts } from '@e2e/opts';

/**
 * Declares User @context with userCurrency @external and fills Transaction
 * amount fields via @fromContext over HTTP entity hops.
 */
const port = Opts(process.argv).getServicePort('transactions');

const amountsByCurrency: Record<string, number> = {
  USD: 100,
  EUR: 90,
  GBP: 80,
};

createServer(
  createYoga({
    schema: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.8"
              import: ["@key", "@context", "@fromContext", "@external", "@shareable"]
            )

          type Query {
            _transactionsPlaceholder: Boolean
          }

          type Currency @shareable {
            id: ID!
            isoCode: String
          }

          type User @key(fields: "id") @context(name: "userContext") {
            id: ID!
            userCurrency: Currency @external
            lastTransaction: Transaction
            transactions: [Transaction]
          }

          type Transaction @key(fields: "id") {
            id: ID!
            amountInUserCurrency(
              currencyCode: String @fromContext(field: "$userContext { userCurrency { isoCode } }")
            ): Int
          }
        `),
        resolvers: {
          User: {
            __resolveReference(ref: { id: string }) {
              return { __typename: 'User', id: ref.id };
            },
            lastTransaction(user: { id: string }) {
              return { __typename: 'Transaction', id: `t-${user.id}-0` };
            },
            transactions(user: { id: string }) {
              // Two list items per user so entity hops must keep the same
              // context group for every Transaction under that User.
              return [
                { __typename: 'Transaction', id: `t-${user.id}-0` },
                { __typename: 'Transaction', id: `t-${user.id}-1` },
              ];
            },
          },
          Transaction: {
            __resolveReference(ref: { id: string }) {
              return { __typename: 'Transaction', id: ref.id };
            },
            amountInUserCurrency(_: unknown, { currencyCode }: { currencyCode?: string | null }) {
              if (currencyCode == null) {
                return null;
              }
              return amountsByCurrency[currencyCode] ?? null;
            },
          },
        },
      },
    ]),
  }),
).listen({ port }, () => {
  console.log(`Transactions subgraph running at http://localhost:${port}/graphql`);
});
