import { createTenv } from '@e2e/tenv';

/**
 * End-to-end repro of https://github.com/ardatan/graphql-mesh/issues/10198
 * (json-schema 0.113 + transport-connect enum / null / date behaviour).
 *
 * Same schema + operations + queries as the issue body; asserts the "Expected"
 * outcomes (restored Connectors parity).
 */
describe('json-schema Connectors enum / null (#10198)', () => {
  const { compose, serve, service } = createTenv(__dirname);

  it('maps body enums, union response enums, missing enum/object null, date passthrough', async () => {
    const shop = await service('shop');
    const { output, result: sdl } = await compose({
      output: 'graphql',
      services: [shop],
    });

    // Connectors selection must bake enum ->match (not bare $ on the union mutation).
    expect(sdl).toMatch(/terms:.*->match\(/);
    expect(sdl).toMatch(/\[@,\s*@\]/);

    const { execute } = await serve({ supergraph: output });

    // Issue query 1: full customer
    await expect(
      execute({
        query: /* GraphQL */ `
          {
            full: customer(id: "full") {
              id
              terms
              address {
                city
              }
            }
          }
        `,
      }),
    ).resolves.toEqual({
      data: {
        full: { id: 'full', terms: '_30', address: { city: 'Haifa' } },
      },
    });

    // Issue query 2: bare customer (missing terms + address)
    await expect(
      execute({
        query: /* GraphQL */ `
          {
            bare: customer(id: "bare") {
              id
              terms
              address {
                city
              }
            }
          }
        `,
      }),
    ).resolves.toEqual({
      data: {
        bare: { id: 'bare', terms: null, address: null },
      },
    });

    // Issue mutation: enum input + date + union response with remapped terms
    const mutation = await execute({
      query: /* GraphQL */ `
        mutation {
          addCustomer(input: { name: "n", terms: _30, since: "2026-12-16" }) {
            __typename
            ... on _DOLLAR_defs_Customer {
              id
              terms
            }
            ... on _DOLLAR_defs_ErrorResponse {
              errorCode
            }
          }
        }
      `,
    });
    expect(mutation.errors).toBeUndefined();
    expect(mutation.data).toEqual({
      addCustomer: {
        __typename: '_DOLLAR_defs_Customer',
        id: 'new',
        terms: '_30',
      },
    });

    // Upstream POST body: JSON enum value 30 (not "_30"), date as calendar string.
    const postLine = shop
      .getStd('out')
      .split('\n')
      .map(l => l.trim())
      .find(l => l.startsWith('POST_BODY '));
    expect(postLine).toBeTruthy();
    expect(JSON.parse(postLine!.slice('POST_BODY '.length))).toEqual({
      name: 'n',
      terms: 30,
      since: '2026-12-16',
    });
  });
});
