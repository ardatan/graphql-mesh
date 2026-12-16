import { createTenv, type Compose, type Service } from '@e2e/tenv';

/**
 * End-to-end repro of https://github.com/ardatan/graphql-mesh/issues/10198
 * (json-schema 0.113 + transport-connect enum / null / date behaviour).
 *
 * Same Shop fixture for Hive Gateway and Apollo Router. Hive runs the full
 * issue queries (including plain oneOf ErrorResponse). Router currently cannot
 * load a Connectors field that returns a plain oneOf union (asserted below).
 */
describe('json-schema Connectors enum / null (#10198)', () => {
  jest.retryTimes(1);
  const { compose, serve, service } = createTenv(__dirname);

  let shop: Service;
  let composition: Compose;

  beforeAll(async () => {
    shop = await service('shop');
    composition = await compose({
      output: 'graphql',
      services: [shop],
    });
  }, 60_000);

  function lastPostBody(stdout: string): unknown {
    const line = stdout
      .split('\n')
      .map(l => l.trim())
      .filter(l => l.startsWith('POST_BODY '))
      .at(-1);
    expect(line).toBeTruthy();
    return JSON.parse(line!.slice('POST_BODY '.length));
  }

  it('composes enum ->match and expanded plain oneOf selection (not bare $)', () => {
    const sdl = composition.result;
    expect(sdl).toMatch(/terms:.*->match\(/);
    expect(sdl).toMatch(/\[@,\s*@\]/);
    expect(sdl).toMatch(/addCustomer[\s\S]*?terms:[\s\S]*?->match\([\s\S]*?errorCode/);
  });

  describe('Hive Gateway', () => {
    it('maps body enums, union branches, missing enum/object null, date passthrough', async () => {
      const { execute } = await serve({
        runner: 'hive',
        supergraph: composition.output,
      });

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

      const mutation = await execute({
        query: /* GraphQL */ `
          mutation {
            addCustomer(input: { name: "n", terms: _30, since: "2026-12-16" }) {
              __typename
              ... on Customer {
                id
                terms
              }
              ... on ErrorResponse {
                errorCode
              }
            }
          }
        `,
      });
      expect(mutation.errors).toBeUndefined();
      expect(mutation.data).toEqual({
        addCustomer: {
          __typename: 'Customer',
          id: 'new',
          terms: '_30',
        },
      });
      expect(lastPostBody(shop.getStd('out'))).toEqual({
        name: 'n',
        terms: 30,
        since: '2026-12-16',
      });

      // Plain oneOf ErrorResponse branch (exclusive fields vs Customer).
      const errMutation = await execute({
        query: /* GraphQL */ `
          mutation {
            addCustomer(input: { name: "err", terms: _0, since: "2026-01-01" }) {
              __typename
              ... on Customer {
                id
                terms
              }
              ... on ErrorResponse {
                errorCode
                errorMessage
              }
            }
          }
        `,
      });
      expect(errMutation.errors).toBeUndefined();
      expect(errMutation.data).toEqual({
        addCustomer: {
          __typename: 'ErrorResponse',
          errorCode: 400,
          errorMessage: 'rejected',
        },
      });
      expect(lastPostBody(shop.getStd('out'))).toEqual({
        name: 'err',
        terms: 0,
        since: '2026-01-01',
      });
    }, 120_000);
  });

  describe('Apollo Router', () => {
    it('cannot load Connectors field returning plain oneOf union (parity gap)', async () => {
      // Same composed supergraph as Hive. Router 2.19 Connectors expand/merge fails
      // for CustomerOrError (union member "does not refer to an existing object");
      // minimal `$` selection also rejects ("connect directives not yet supported on union").
      await expect(
        serve({
          runner: 'apollo-router',
          supergraph: composition.output,
        }),
      ).rejects.toThrow(
        /Union type .*CustomerOrError.*does not refer to an existing object|connect directives not yet supported on union/i,
      );
    }, 120_000);
  });
});
