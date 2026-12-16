import { createTenv, type Compose, type ServeRunner, type Service } from '@e2e/tenv';

/**
 * End-to-end repro of https://github.com/ardatan/graphql-mesh/issues/10198
 * (json-schema 0.113 + transport-connect enum / null / date behaviour).
 *
 * Same Shop fixture on Hive Gateway and Apollo Router. Plain oneOf unions emit
 * Connectors v0.4 abstract-type spreads (`__typename` + `->match`) so both runners
 * can resolve Customer vs ErrorResponse.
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

  /** Only complete newline-terminated `POST_BODY …\n` records (ignore a trailing partial chunk). */
  function completePostBodies(stdout: string): string[] {
    const lines: string[] = [];
    let start = 0;
    while (start < stdout.length) {
      const nl = stdout.indexOf('\n', start);
      if (nl < 0) {
        break;
      }
      const line = stdout.slice(start, nl).trim();
      if (line.startsWith('POST_BODY ')) {
        lines.push(line);
      }
      start = nl + 1;
    }
    return lines;
  }

  function lastPostBody(stdout: string): unknown {
    const line = completePostBodies(stdout).at(-1);
    expect(line).toBeTruthy();
    return JSON.parse(line!.slice('POST_BODY '.length));
  }

  /** Shop logs POST_BODY before responding; wait so we never read a stale/partial line. */
  async function waitForPostBody(prevCount: number): Promise<unknown> {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const lines = completePostBodies(shop.getStd('out'));
      if (lines.length > prevCount) {
        return JSON.parse(lines.at(-1)!.slice('POST_BODY '.length));
      }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error(`Timed out waiting for POST_BODY after count ${prevCount}`);
  }

  it('composes abstract-type oneOf selection with enum ->match (not bare $)', () => {
    const sdl = composition.result;
    expect(sdl).toMatch(/terms:.*->match\(/);
    expect(sdl).toMatch(/\[@,\s*@\]/);
    // join__directive args may escape quotes in the printed SDL.
    expect(sdl).toMatch(/__typename:\s*\\*"Customer\\*"/);
    expect(sdl).toMatch(/__typename:\s*\\*"ErrorResponse\\*"/);
    expect(sdl).toMatch(/\$\(id\s*\?\?\s*null\)->match\(/);
    expect(sdl).toMatch(/\$\(errorCode\s*\?\?\s*null\)->match\(/);
  });

  describe.each(['hive', 'apollo-router'] as ServeRunner[])('execute with %s', runner => {
    it('maps body enums, union branches, missing enum/object null, date passthrough', async () => {
      const { execute } = await serve({
        runner,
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

      const postsBeforeCustomer = completePostBodies(shop.getStd('out')).length;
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
      await expect(waitForPostBody(postsBeforeCustomer)).resolves.toEqual({
        name: 'n',
        terms: 30,
        since: '2026-12-16',
      });

      const postsBeforeError = completePostBodies(shop.getStd('out')).length;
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
      await expect(waitForPostBody(postsBeforeError)).resolves.toEqual({
        name: 'err',
        terms: 0,
        since: '2026-01-01',
      });
    }, 120_000);
  });
});
