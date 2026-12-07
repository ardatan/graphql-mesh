import { createTenv, type ServeRunner, type Service } from '@e2e/tenv';
import { fetch } from '@whatwg-node/fetch';

/**
 * Side-by-side Hive Gateway and Apollo Router for Connect `http.queryParams`.
 *
 * Includes the OpenAPI/json-schema loader emit shape for deepObject
 * (`"filter[gt]": $args.filter.gt`). Unexpanded `filter: $args.filter` and
 * OData `"@colors": $args.colors` stay Mesh-only (Router rejects object-valued
 * expressions; Mesh JSON.stringifies `@` aliases) and are covered in unit tests.
 */
describe('Connect queryParams Hive vs Apollo Router', () => {
  jest.retryTimes(1);
  const { compose, serve, service } = createTenv(__dirname);

  let upstream: Service;

  beforeAll(async () => {
    upstream = await service('upstream');
  }, 60_000);

  async function resetUrls() {
    await fetch(`http://127.0.0.1:${upstream.port}/_reset`, { method: 'POST' });
  }

  async function urls(): Promise<string[]> {
    const res = await fetch(`http://127.0.0.1:${upstream.port}/_urls`);
    return res.json() as Promise<string[]>;
  }

  describe.each(['hive', 'apollo-router'] as ServeRunner[])('execute with %s', runner => {
    async function boot() {
      const composition = await compose({
        services: [upstream],
        output: 'graphql',
      });
      return serve({
        runner,
        supergraph: composition.output,
      });
    }

    it('bare $args omits nulls', async () => {
      await resetUrls();
      const { execute } = await boot();
      const result = await execute({
        query: /* GraphQL */ `
          {
            byArgs(limit: 5) {
              name
            }
          }
        `,
      });
      expect(result.errors).toBeFalsy();
      const decoded = decodeURIComponent((await urls())[0] || '');
      expect(decoded).toContain('limit=5');
      expect(decoded).not.toMatch(/availability=/);
    });

    it('renames and repeats array ids (id: $args.ids)', async () => {
      await resetUrls();
      const { execute } = await boot();
      const result = await execute({
        query: /* GraphQL */ `
          {
            byIds(ids: ["1", "2", "3"]) {
              name
            }
          }
        `,
      });
      expect(result.errors).toBeFalsy();
      const decoded = decodeURIComponent((await urls())[0] || '');
      expect(decoded).toContain('id=1');
      expect(decoded).toContain('id=2');
      expect(decoded).toContain('id=3');
    });

    it('literal limit: $(10)', async () => {
      await resetUrls();
      const { execute } = await boot();
      const result = await execute({
        query: /* GraphQL */ `
          {
            withLimit {
              name
            }
          }
        `,
      });
      expect(result.errors).toBeFalsy();
      const decoded = decodeURIComponent((await urls())[0] || '');
      expect(decoded).toContain('limit=10');
    });

    it('append-only source + connect queryParams (no dedupe)', async () => {
      await resetUrls();
      const { execute } = await boot();
      const result = await execute({
        query: /* GraphQL */ `
          {
            appendProbe {
              name
            }
          }
        `,
      });
      expect(result.errors).toBeFalsy();
      const decoded = decodeURIComponent((await urls())[0] || '');
      expect(decoded).toContain('shared=from-source');
      expect(decoded).toContain('limit=10');
      expect(decoded).toContain('shared=from-connect-path');
      expect(decoded).toContain('shared=from-connect-qp');
      const sharedCount = (decoded.match(/shared=/g) || []).length;
      expect(sharedCount).toBeGreaterThanOrEqual(3);
    });

    it('loader deepObject emit shape (filter[gt]: $args.filter.gt) matches both runners', async () => {
      await resetUrls();
      const { execute } = await boot();
      const result = await execute({
        query: /* GraphQL */ `
          {
            nested(filter: { gt: 1, lt: 9 }) {
              name
            }
          }
        `,
      });
      expect(result.errors).toBeFalsy();
      const decoded = decodeURIComponent((await urls())[0] || '');
      expect(decoded).toContain('filter[gt]=1');
      expect(decoded).toContain('filter[lt]=9');
    });
  });
});
