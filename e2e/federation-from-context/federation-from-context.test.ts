import { createTenv } from '@e2e/tenv';

/**
 * Apollo GraphOS use-contexts scenario #4 (cross-subgraph @external + @fromContext):
 * https://www.apollographql.com/docs/graphos/schema-design/federated-schemas/entities/use-contexts
 *
 * accounts owns User.userCurrency; transactions declares User @context with
 * userCurrency @external and Transaction.amountInUserCurrency @fromContext.
 * Compose via Apollo IntrospectAndCompose (join v0.5 + contextArguments).
 */
const { serve, service, composeWithApollo } = createTenv(__dirname);

it('cross-subgraph fromContext fills amountInUserCurrency from accounts currency', async () => {
  await using accounts = await service('accounts');
  await using transactions = await service('transactions');
  const { output } = await composeWithApollo({
    services: [accounts, transactions],
  });
  await using gw = await serve({ supergraph: output });

  const result = await gw.execute({
    query: /* GraphQL */ `
      {
        users {
          lastTransaction {
            amountInUserCurrency
          }
        }
      }
    `,
  });

  expect(result.errors).toBeUndefined();
  expect(result).toEqual({
    data: {
      users: [
        { lastTransaction: { amountInUserCurrency: 100 } },
        { lastTransaction: { amountInUserCurrency: 90 } },
      ],
    },
  });
});

it('composes join v0.5 contextArguments for amountInUserCurrency', async () => {
  await using accounts = await service('accounts');
  await using transactions = await service('transactions');
  const { result } = await composeWithApollo({
    services: [accounts, transactions],
    maskServicePorts: true,
  });

  expect(result).toContain('join/v0.5');
  expect(result).toContain('contextArguments');
  expect(result).toContain('userCurrency');
  expect(result).toContain('amountInUserCurrency');
});
