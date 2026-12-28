/**
 * Runtime gates for planning-large and the 4-subgraph suite queries.
 * A regression fails when a query returns GraphQL errors or wrong data, or when
 * traced sequential steps or subgraph fetches are worse than the in-repo query
 * planner. The 4-subgraph data must equal what Hive Router QP returns.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'graphql';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { execute } from '@graphql-tools/executor';
import { getStitchedSchemaFromSupergraphSdl } from '../../src/supergraph';
import {
  bestTrace,
  PLANNING_LARGE_SUBGRAPH_ORIGIN,
  PLANNING_LARGE_TRACE_DELAY_MS,
  PLANNING_LARGE_TRACE_RUNS,
  startPlanningLargeSubgraphs,
  traceFromFetches,
} from '../fixtures/planning-large/mockServer.js';
import { planWithRouterQp, qpPlanQuality } from '../fixtures/planning-large/qpPlanQuality.js';
import { QUERIES } from '../fixtures/planning-large/queries.js';
import { SMALL_QUERIES } from '../fixtures/planning-small/queries.js';
import { createSmallPlanningSchema, traceSmallFetches } from '../fixtures/planning-small/schema.js';
import { composeLocalSchemasWithApollo } from '../helpers/composeLocalSchemasWithApollo';

const LARGE_RUNTIME_STICKY = {
  product_page: { fetches: 51, steps: 7 },
  search: { fetches: 34, steps: 7 },
  checkout: { fetches: 54, steps: 7 },
  order_history: { fetches: 58, steps: 8 },
} as const;

const SMALL_RUNTIME_STICKY = {
  simple: { fetches: 1, steps: 1 },
  federated: { fetches: 4, steps: 2 },
  complex: { fetches: 5, steps: 3 },
} as const;

function missingValuePaths(value: unknown, path = 'data'): string[] {
  if (value == null) {
    return [path];
  }
  if (typeof value !== 'object') {
    return [];
  }
  return Object.entries(value).flatMap(([key, child]) =>
    missingValuePaths(child, `${path}.${key}`),
  );
}

async function traceQuery(
  schema: Parameters<typeof execute>[0]['schema'],
  query: string,
  startTrace: (delayMs?: number) => void,
  stopTrace: () => ReturnType<typeof traceFromFetches> extends never ? never : any,
  traceOf: (fetches: any) => { fetches: number; steps?: number; depth?: number },
) {
  const runs = [];
  for (let i = 0; i < PLANNING_LARGE_TRACE_RUNS; i++) {
    startTrace(PLANNING_LARGE_TRACE_DELAY_MS);
    const result: any = await execute({ schema, document: parse(query) });
    const fetches = stopTrace();
    expect(result.errors ?? []).toEqual([]);
    expect(result.data).toBeTruthy();
    runs.push(traceOf(fetches));
  }
  const best = bestTrace(
    runs.map(run => ({
      fetches: run.fetches,
      subgraphs: run.fetches,
      depth: run.depth ?? run.steps ?? 0,
    })),
  );
  expect(best).not.toBeNull();
  return best!;
}

describe('planning runtime gates', () => {
  it('executes planning-large queries and stays within planner and sticky limits', async () => {
    const fixtureDir = join(__dirname, '../fixtures/planning-large');
    const server = await startPlanningLargeSubgraphs(join(fixtureDir, 'subgraphs'));
    try {
      expect(server.subgraphCount).toBe(80);
      const supergraphSdl = readFileSync(join(fixtureDir, 'supergraph.graphql'), 'utf8').replaceAll(
        PLANNING_LARGE_SUBGRAPH_ORIGIN,
        server.url,
      );
      const schema = getStitchedSchemaFromSupergraphSdl({ supergraphSdl });
      for (const name of Object.keys(QUERIES) as Array<keyof typeof QUERIES>) {
        const query = QUERIES[name].replaceAll('__ID__', '1');
        const result: any = await execute({ schema, document: parse(query) });
        expect(result.errors ?? []).toEqual([]);
        expect(result.data).toBeTruthy();
        // The mock subgraphs answer every field, so a null is a field Mesh never fetched.
        expect(missingValuePaths(result.data)).toEqual([]);
        const traced = await traceQuery(
          schema,
          query,
          delay => server.startTrace(delay),
          () => server.stopTrace(),
          fetches => traceFromFetches(fetches),
        );
        const qp = qpPlanQuality(planWithRouterQp(supergraphSdl, query, null));
        expect(traced.depth).toBeLessThanOrEqual(qp.steps);
        expect(traced.fetches).toBeLessThanOrEqual(qp.fetches);
        expect(traced.depth).toBeLessThanOrEqual(LARGE_RUNTIME_STICKY[name].steps);
        expect(traced.fetches).toBeLessThanOrEqual(LARGE_RUNTIME_STICKY[name].fetches);
      }
    } finally {
      await server.close();
    }
  }, 180_000);

  it('executes 4-subgraph queries and stays within sticky runtime limits', async () => {
    const fixture = await createSmallPlanningSchema();
    for (const name of Object.keys(SMALL_QUERIES) as Array<keyof typeof SMALL_QUERIES>) {
      const query = SMALL_QUERIES[name].replaceAll('__ID__', '1');
      const document = parse(query);
      const result: any = await execute({ schema: fixture.schema, document });
      expect(result.errors ?? []).toEqual([]);
      const routerResult: any = await fixture.routerExecutor({ document });
      expect(routerResult.errors ?? []).toEqual([]);
      expect(routerResult.data).toBeTruthy();
      expect(result.data).toEqual(routerResult.data);
      const traced = await traceQuery(
        fixture.schema,
        query,
        delay => fixture.startTrace(delay),
        () => fixture.stopTrace(),
        fetches => traceSmallFetches(fetches),
      );
      const qp = qpPlanQuality(planWithRouterQp(fixture.supergraphSdl, query, null));
      expect(traced.depth).toBeLessThanOrEqual(qp.steps);
      expect(traced.fetches).toBeLessThanOrEqual(qp.fetches);
      expect(traced.depth).toBeLessThanOrEqual(SMALL_RUNTIME_STICKY[name].steps);
      expect(traced.fetches).toBeLessThanOrEqual(SMALL_RUNTIME_STICKY[name].fetches);
    }
  }, 60_000);

  describe('nested keys that a root field already returned', () => {
    const skus: Record<string, string> = { v1: 'S1', v2: 'S2' };
    const items = [
      { id: 'i1', variant: { id: 'v1' }, related: [{ id: 'v2' }, null] },
      null,
      { id: 'i2', variant: null, related: null },
    ];
    const typeDefs = {
      carts: /* GraphQL */ `
        type Query {
          cart: Cart
        }
        type Cart @key(fields: "id") {
          id: ID!
          items: [CartItem]
        }
        type CartItem @key(fields: "id") {
          id: ID!
          variant: Variant
          related: [Variant]
        }
        type Variant @key(fields: "id") {
          id: ID!
        }
      `,
      catalog: /* GraphQL */ `
        type Query {
          variants: [Variant]
        }
        type Variant @key(fields: "id") @key(fields: "sku") {
          id: ID!
          sku: String
        }
      `,
      shipping: /* GraphQL */ `
        type Query {
          carriers: [String]
        }
        type CartItem @key(fields: "id") {
          id: ID!
          variant: Variant @external
          shipping: String @requires(fields: "variant { id }")
        }
        type Variant @key(fields: "id") {
          id: ID!
        }
      `,
    };
    const resolvers = {
      carts: {
        Query: { cart: () => ({ id: 'c1', items }) },
        CartItem: {
          __resolveReference: ({ id }: { id: string }) => items.find(item => item?.id === id),
        },
      },
      catalog: {
        Variant: { __resolveReference: ({ id }: { id: string }) => ({ id, sku: skus[id] }) },
      },
      shipping: {
        CartItem: {
          shipping: ({ variant }: { variant?: { id: string } }) => `ships ${variant?.id ?? 'none'}`,
        },
      },
    };
    const requests: string[] = [];
    let schema: Parameters<typeof execute>[0]['schema'];

    beforeAll(async () => {
      const link =
        'extend schema @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key", "@external", "@requires"])';
      const names = Object.keys(typeDefs) as Array<keyof typeof typeDefs>;
      const subgraphs = names.map(name => ({
        name,
        schema: buildSubgraphSchema([
          { typeDefs: parse(link + typeDefs[name]), resolvers: resolvers[name] },
        ]),
      }));
      schema = getStitchedSchemaFromSupergraphSdl({
        supergraphSdl: await composeLocalSchemasWithApollo(subgraphs),
        onSubschemaConfig(config) {
          const subgraph = subgraphs.find(({ name }) => name === config.name.toLowerCase())!;
          const executor = createDefaultExecutor(subgraph.schema);
          config.executor = request => {
            requests.push(subgraph.name);
            return executor(request);
          };
        },
      });
    });

    it.each([
      [
        'for another subgraph to extend',
        '{ cart { items { id variant { sku } } } }',
        [{ id: 'i1', variant: { sku: 'S1' } }, null, { id: 'i2', variant: null }],
        ['carts', 'catalog'],
      ],
      [
        'for a field that requires them',
        '{ cart { items { shipping } } }',
        [{ shipping: 'ships v1' }, null, { shipping: 'ships none' }],
        ['carts', 'shipping'],
      ],
      [
        'in a list with nulls',
        '{ cart { items { related { sku } } } }',
        [{ related: [{ sku: 'S2' }, null] }, null, { related: null }],
        ['carts', 'catalog'],
      ],
    ])('are not requested again %s', async (_, query, expected, expectedRequests) => {
      requests.length = 0;
      const result = await execute({ schema, document: parse(query) });
      expect(result).toEqual({ data: { cart: { items: expected } } });
      expect(requests).toEqual(expectedRequests);
    });
  });
});
