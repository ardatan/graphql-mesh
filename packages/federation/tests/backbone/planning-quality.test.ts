/**
 * Plan quality gates for sequential steps and subgraph fetches.
 * Mesh must be at least as good as the in-repo query planner.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Kind, parse } from 'graphql';
import {
  buildQueryPlan,
  collectExecutableNodes,
  type PlanDraftNode,
  type QueryPlanNode,
} from '@graphql-tools/stitch';
import { planTree } from '../../../stitch/tests/backbone/planTree';
import { getStitchedSchemaFromSupergraphSdl } from '../../src/supergraph';
import { planWithRouterQp, qpPlanQuality } from '../fixtures/planning-large/qpPlanQuality.js';
import { QUERIES } from '../fixtures/planning-large/queries.js';
import { SMALL_QUERIES } from '../fixtures/planning-small/queries.js';
import { createSmallPlanningSchema } from '../fixtures/planning-small/schema.js';

const LARGE_SDL = readFileSync(
  join(__dirname, '../fixtures/planning-large/supergraph.graphql'),
  'utf8',
);

const LARGE_STICKY = {
  product_page: { fetches: 53, steps: 7 },
  search: { fetches: 35, steps: 7 },
  checkout: { fetches: 55, steps: 7 },
  order_history: { fetches: 58, steps: 8 },
} as const;

const SMALL_STICKY = {
  simple: { fetches: 1, steps: 1 },
  federated: { fetches: 6, steps: 4 },
  complex: { fetches: 6, steps: 4 },
} as const;

const LARGE_PLAN_MS = {
  product_page: 8_000,
  search: 3_000,
  checkout: 400,
  order_history: 600,
} as const;

const SMALL_PLAN_MS = {
  simple: 15,
  federated: 20,
  complex: 25,
} as const;

function meshPlanQuality(root: PlanDraftNode): { fetches: number; steps: number } {
  const nodes: QueryPlanNode[] = [];
  collectExecutableNodes(root, nodes, {});
  const http = nodes.filter(node => node.kind === 'Fetch' || node.kind === 'BatchFetch');
  const byId = new Map<string, (typeof http)[number]>();
  for (const node of http) {
    if (node.id) {
      byId.set(node.id, node);
    }
    for (const id of node.completesIds ?? []) {
      byId.set(id, node);
    }
  }
  const memo = new Map<string, number>();
  const depthOf = (id: string, stack: Set<string>): number => {
    const cached = memo.get(id);
    if (cached != null) {
      return cached;
    }
    const node = byId.get(id);
    if (!node || stack.has(id)) {
      return 0;
    }
    stack.add(id);
    let depth = 1;
    for (const dep of node.dependsOn ?? []) {
      depth = Math.max(depth, 1 + depthOf(dep, stack));
    }
    stack.delete(id);
    memo.set(id, depth);
    return depth;
  };
  let steps = 0;
  for (const node of http) {
    if (node.id) {
      steps = Math.max(steps, depthOf(node.id, new Set()));
    }
  }
  return { fetches: http.length, steps };
}

function planQuality(
  schema: ReturnType<typeof getStitchedSchemaFromSupergraphSdl>,
  sdl: string,
  query: string,
) {
  const document = parse(query);
  const op = document.definitions.find(def => def.kind === Kind.OPERATION_DEFINITION)!;
  const started = Date.now();
  const plan = buildQueryPlan(schema, op, {});
  const elapsed = Date.now() - started;
  expect(plan.incomplete).toBe(false);
  const mesh = meshPlanQuality(planTree(plan));
  const qp = qpPlanQuality(planWithRouterQp(sdl, query, op.name?.value ?? null));
  return { mesh, qp, elapsed };
}

describe('planning quality vs query planner', () => {
  it('keeps planning-large steps, fetches, and plan time within sticky bounds', () => {
    const schema = getStitchedSchemaFromSupergraphSdl({ supergraphSdl: LARGE_SDL });
    for (const name of Object.keys(QUERIES) as Array<keyof typeof QUERIES>) {
      const query = QUERIES[name].replaceAll('__ID__', '1');
      planQuality(schema, LARGE_SDL, query);
      const { mesh, qp, elapsed } = planQuality(schema, LARGE_SDL, query);
      expect(mesh.fetches).toBeLessThanOrEqual(qp.fetches);
      expect(mesh.steps).toBeLessThanOrEqual(qp.steps);
      expect(mesh.fetches).toBeLessThanOrEqual(LARGE_STICKY[name].fetches);
      expect(mesh.steps).toBeLessThanOrEqual(LARGE_STICKY[name].steps);
      expect(elapsed).toBeLessThan(LARGE_PLAN_MS[name]);
    }
  }, 120_000);

  it('keeps 4-subgraph steps, fetches, and plan time within sticky bounds', async () => {
    const fixture = await createSmallPlanningSchema();
    for (const name of Object.keys(SMALL_QUERIES) as Array<keyof typeof SMALL_QUERIES>) {
      const query = SMALL_QUERIES[name].replaceAll('__ID__', '1');
      planQuality(fixture.schema, fixture.supergraphSdl, query);
      const { mesh, qp, elapsed } = planQuality(fixture.schema, fixture.supergraphSdl, query);
      expect(mesh.fetches).toBeLessThanOrEqual(qp.fetches);
      expect(mesh.steps).toBeLessThanOrEqual(qp.steps);
      expect(mesh.fetches).toBeLessThanOrEqual(SMALL_STICKY[name].fetches);
      expect(mesh.steps).toBeLessThanOrEqual(SMALL_STICKY[name].steps);
      expect(elapsed).toBeLessThan(SMALL_PLAN_MS[name]);
    }
  }, 60_000);
});
