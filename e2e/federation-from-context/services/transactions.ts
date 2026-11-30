import { createServer } from 'http';
import { parse } from 'graphql';
import { createYoga } from 'graphql-yoga';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { Opts } from '@e2e/opts';

/**
 * Apollo use-contexts scenario #4 — @context + @fromContext with @external userCurrency.
 * https://www.apollographql.com/docs/graphos/schema-design/federated-schemas/entities/use-contexts
 */
const port = Opts(process.argv).getServicePort('transactions');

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
          }

          type Transaction @key(fields: "id") {
            id: ID!
            amountInUserCurrency(
              currencyCode: String
                @fromContext(field: "$userContext { userCurrency { isoCode } }")
            ): Int
          }
        `),
        resolvers: {
          User: {
            __resolveReference(ref: { id: string }) {
              return { __typename: 'User', id: ref.id };
            },
            lastTransaction(user: { id: string }) {
              return { __typename: 'Transaction', id: `t-${user.id}` };
            },
          },
          Transaction: {
            __resolveReference(ref: { id: string }) {
              return { __typename: 'Transaction', id: ref.id };
            },
            amountInUserCurrency(
              _: unknown,
              { currencyCode }: { currencyCode?: string | null },
            ) {
              if (currencyCode === 'USD') return 100;
              if (currencyCode === 'EUR') return 90;
              return null;
            },
          },
        },
      },
    ]),
  }),
).listen({ port }, () => {
  console.log(`Transactions subgraph running at http://localhost:${port}/graphql`);
});
