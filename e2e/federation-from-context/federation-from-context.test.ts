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

  // Parse the composed SDL and assert Transaction.amountInUserCurrency's
  // @join__field binds currencyCode to the expected context selection.
  const { parse, Kind } = await import('graphql');
  const doc = parse(result);
  let amountField: any;
  for (const def of doc.definitions) {
    if (def.kind === Kind.OBJECT_TYPE_DEFINITION && def.name.value === 'Transaction') {
      amountField = def.fields?.find(f => f.name.value === 'amountInUserCurrency');
      break;
    }
  }
  expect(amountField).toBeTruthy();
  const joinFields = (amountField.directives ?? []).filter(
    (d: { name: { value: string } }) => d.name.value === 'join__field',
  );
  const withContextArgs = joinFields.find((d: { arguments?: readonly any[] }) =>
    (d.arguments ?? []).some(
      (a: { name: { value: string } }) => a.name.value === 'contextArguments',
    ),
  );
  expect(withContextArgs).toBeTruthy();
  const printed = result.slice(
    result.indexOf('amountInUserCurrency'),
    result.indexOf('amountInUserCurrency') + 500,
  );
  expect(printed).toMatch(/currencyCode/);
  expect(printed).toMatch(/userCurrency/);
  expect(printed).toMatch(/isoCode/);
});
