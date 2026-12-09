import { createTenv } from '@e2e/tenv';

/**
 * Federation @context / @fromContext through a running Mesh gateway with real HTTP
 * subgraphs. Cross-subgraph coverage uses accounts + transactions; same-subgraph
 * nearest-ancestor / wrapper / type-condition cases use shop.
 */
const { serve, service, compose, composeWithApollo } = createTenv(__dirname);

async function startAccountsAndTransactions() {
  const accounts = await service('accounts');
  const transactions = await service('transactions');
  return { accounts, transactions };
}

it('cross-subgraph @fromContext fills amountInUserCurrency from accounts currency', async () => {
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
          id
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
        { id: 'u1', lastTransaction: { amountInUserCurrency: 100 } },
        { id: 'u2', lastTransaction: { amountInUserCurrency: 90 } },
        { id: 'u3', lastTransaction: { amountInUserCurrency: null } },
      ],
    },
  });
});

it('list entity hops keep distinct @fromContext groups per user', async () => {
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
          id
          transactions {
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
        {
          id: 'u1',
          transactions: [{ amountInUserCurrency: 100 }, { amountInUserCurrency: 100 }],
        },
        {
          id: 'u2',
          transactions: [{ amountInUserCurrency: 90 }, { amountInUserCurrency: 90 }],
        },
        {
          id: 'u3',
          transactions: [{ amountInUserCurrency: null }, { amountInUserCurrency: null }],
        },
      ],
    },
  });
});

it('missing @context value yields null for nullable @fromContext args', async () => {
  await using accounts = await service('accounts');
  await using transactions = await service('transactions');
  const { output } = await composeWithApollo({
    services: [accounts, transactions],
  });
  await using gw = await serve({ supergraph: output });

  const result = await gw.execute({
    query: /* GraphQL */ `
      {
        user(id: "u3") {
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
      user: { lastTransaction: { amountInUserCurrency: null } },
    },
  });
});

it('Mesh Compose emits join v0.5 contextArguments and serves @fromContext over HTTP', async () => {
  await using accounts = await service('accounts');
  await using transactions = await service('transactions');
  const { output, result: sdl } = await compose({
    services: [accounts, transactions],
    output: 'graphql',
  });

  expect(sdl).toContain('join/v0.5');
  expect(sdl).toContain('contextArguments');
  expect(sdl).toContain('amountInUserCurrency');
  expect(sdl).toMatch(/currencyCode/);
  expect(sdl).toMatch(/userCurrency/);
  expect(sdl).toMatch(/isoCode/);

  await using gw = await serve({ supergraph: output });
  const result = await gw.execute({
    query: /* GraphQL */ `
      {
        users {
          id
          lastTransaction {
            amountInUserCurrency
          }
        }
      }
    `,
  });

  expect(result.errors).toBeUndefined();
  expect(result.data).toEqual({
    users: [
      { id: 'u1', lastTransaction: { amountInUserCurrency: 100 } },
      { id: 'u2', lastTransaction: { amountInUserCurrency: 90 } },
      { id: 'u3', lastTransaction: { amountInUserCurrency: null } },
    ],
  });
});

it('composes join v0.5 contextArguments for amountInUserCurrency', async () => {
  const { accounts, transactions } = await startAccountsAndTransactions();
  await using _a = accounts;
  await using _t = transactions;
  const { result } = await composeWithApollo({
    services: [accounts, transactions],
    maskServicePorts: true,
  });

  expect(result).toContain('join/v0.5');
  expect(result).toContain('contextArguments');
  expect(result).toContain('userCurrency');
  expect(result).toContain('amountInUserCurrency');

  const { parse, Kind } = await import('graphql');
  const doc = parse(result);
  let amountField: any;
  for (const def of doc.definitions) {
    if (def.kind === Kind.OBJECT_TYPE_DEFINITION && def.name.value === 'Transaction') {
      amountField = def.fields?.find(
        (f: { name: { value: string } }) => f.name.value === 'amountInUserCurrency',
      );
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

it('nearest @context ancestor wins over grandparent', async () => {
  await using shop = await service('shop');
  const { output } = await composeWithApollo({ services: [shop] });
  await using gw = await serve({ supergraph: output });

  const result = await gw.execute({
    query: /* GraphQL */ `
      {
        department {
          aisle {
            item {
              pricedInRegion
            }
          }
        }
      }
    `,
  });

  expect(result.errors).toBeUndefined();
  expect(result).toEqual({
    data: {
      department: {
        aisle: {
          item: { pricedInRegion: 2 },
        },
      },
    },
  });
});

it('reads @fromContext through an intermediate wrapper ancestor', async () => {
  await using shop = await service('shop');
  const { output } = await composeWithApollo({ services: [shop] });
  await using gw = await serve({ supergraph: output });

  const result = await gw.execute({
    query: /* GraphQL */ `
      {
        shelf {
          bin {
            products {
              amount
            }
          }
        }
      }
    `,
  });

  expect(result.errors).toBeUndefined();
  expect(result).toEqual({
    data: {
      shelf: {
        bin: {
          products: [{ amount: 80 }, { amount: 80 }],
        },
      },
    },
  });
});

it('type-conditioned @fromContext selections branch by provider type', async () => {
  await using shop = await service('shop');
  const { output } = await composeWithApollo({ services: [shop] });
  await using gw = await serve({ supergraph: output });

  const result = await gw.execute({
    query: /* GraphQL */ `
      {
        a {
          child {
            prop1
            prop2
          }
        }
        b {
          child {
            prop1
            prop2
          }
        }
        c {
          child {
            prop1
            prop2
          }
        }
      }
    `,
  });

  expect(result.errors).toBeUndefined();
  expect(result).toEqual({
    data: {
      a: { child: { prop1: 1, prop2: 10 } },
      b: { child: { prop1: 2, prop2: 20 } },
      c: { child: { prop1: 3, prop2: 30 } },
    },
  });
});
