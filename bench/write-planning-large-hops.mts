/**
 * Fetch-count and cold plan-time sidecar for Bench sticky (visibility + gate).
 *
 * Same fixture as unit fold-gates. Sticky fails if Mesh subgraph fetches > master
 * fetches or Mesh fetches > reference planner fetches (strict). Plan time is a
 * separate sidecar: two timed runs after a warmup, mean milliseconds, lower is better.
 *
 * The reference planner uses {@link ROUTER_QP_OPTIONS} (`entityReuse: true`),
 * same as fold-gates and the federation benches (`ENTITY_REUSE_ENABLED` in benchConfig).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Kind, parse, type FragmentDefinitionNode, type OperationDefinitionNode } from 'graphql';
import type { PlanNode } from '@graphql-hive/router-query-planner';
import { getStitchedSchemaFromSupergraphSdl } from '@graphql-tools/federation';
import { buildQueryPlan, type QueryPlanNode } from '@graphql-tools/stitch';
import {
  qpPlanQuality,
  type QpPlanQuality,
} from '../packages/federation/tests/fixtures/planning-large/qpPlanQuality.js';
import { QUERIES } from '../packages/federation/tests/fixtures/planning-large/queries.js';
import { ROUTER_QP_OPTIONS } from '../packages/federation/tests/fixtures/routerQpOptions.js';

const FIXTURE_DIR = join(process.cwd(), 'packages/federation/tests/fixtures/planning-large');
const SDL = readFileSync(join(FIXTURE_DIR, 'supergraph.graphql'), 'utf8');
const OUT = join(process.cwd(), 'bench/planning-large-hops.json');
const OUT_PLAN_TIMES = join(process.cwd(), 'bench/planning-large-plan-times.json');
const PLAN_TIME_RUNS = 2;

/** Planning-large medium query used for cold plan-time coverage. */
const MEDIUM = `
fragment ProductBits on Product {
  __typename
  id
  name
  slug
  sku
  listPriceCents
  salePriceCents
  brand { id name slug }
  reviews { id rating title author { id displayName } }
}
query LargeMedium {
  product(id: "1") {
    ...ProductBits
    ... on PhysicalProduct { weightGrams material }
    ... on DigitalProduct { downloadSizeMb }
    related { ...ProductBits }
  }
  search(term: "shoes") {
    __typename
    ... on PhysicalProduct { ...ProductBits weightGrams }
    ... on DigitalProduct { ...ProductBits downloadSizeMb }
    ... on Category { id name products { ...ProductBits } }
  }
}
`;

const PLAN_TIME_QUERIES: Array<{ name: string; source: string }> = [
  { name: 'medium', source: MEDIUM },
  { name: 'checkout', source: QUERIES.checkout.replaceAll('__ID__', '1') },
  { name: 'order_history', source: QUERIES.order_history.replaceAll('__ID__', '1') },
  { name: 'search', source: QUERIES.search.replaceAll('__ID__', '1') },
  { name: 'product_page', source: QUERIES.product_page.replaceAll('__ID__', '1') },
];

/** Comma-separated names: time only these queries and skip the hop sidecar. */
const ONLY_QUERIES = process.env.BENCH_PLAN_TIME_QUERIES?.split(',');

function parsePlanDoc(source: string): {
  operation: OperationDefinitionNode;
  fragments: Record<string, FragmentDefinitionNode>;
} {
  const document = parse(source);
  const operation = document.definitions.find(
    (d): d is OperationDefinitionNode => d.kind === Kind.OPERATION_DEFINITION,
  )!;
  const fragments: Record<string, FragmentDefinitionNode> = {};
  for (const def of document.definitions) {
    if (def.kind === Kind.FRAGMENT_DEFINITION) {
      fragments[def.name.value] = def;
    }
  }
  return { operation, fragments };
}

function meanMs(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function countBackboneHops(plan: ReturnType<typeof buildQueryPlan>): number {
  return plan.plan.nodes.filter(node => node.kind === 'Fetch' || node.kind === 'BatchFetch').length;
}

/** Longest dependsOn chain over Fetch and BatchFetch nodes. */
function meshPlanSteps(plan: ReturnType<typeof buildQueryPlan>): number {
  const hops = plan.plan.nodes.filter(
    (node): node is Extract<QueryPlanNode, { kind: 'Fetch' | 'BatchFetch' }> =>
      node.kind === 'Fetch' || node.kind === 'BatchFetch',
  );
  const byId = new Map<string, (typeof hops)[number]>();
  for (const node of hops) {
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
  for (const node of hops) {
    if (node.id) {
      steps = Math.max(steps, depthOf(node.id, new Set()));
    }
  }
  return steps;
}

function countHiveRouterRustQueryPlannerFetches(plan: { node?: unknown }): number {
  let fetches = 0;
  const walk = (n: unknown) => {
    if (!n || typeof n !== 'object') return;
    const o = n as Record<string, unknown>;
    if (o.kind === 'Fetch' || o.kind === 'BatchFetch') fetches++;
    for (const v of Object.values(o)) {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') walk(v);
    }
  };
  walk(plan.node);
  return fetches;
}

const { QueryPlanner } = await import('@graphql-hive/router-query-planner');
const schema = getStitchedSchemaFromSupergraphSdl({ supergraphSdl: SDL });
const hiveRouterRustQp = new QueryPlanner(SDL, ROUTER_QP_OPTIONS);

const warmupSource = 'query Warm { product(id: "1") { id name sku } }';
const warmup = parsePlanDoc(warmupSource);
buildQueryPlan(schema, warmup.operation, warmup.fragments);
hiveRouterRustQp.plan(warmupSource, 'Warm', new Set(), 0);

const queries: Record<
  string,
  {
    backbone: number;
    hiveRouterRustQp: number;
    ratio: number;
    meshSteps: number;
    queryPlannerSteps: number;
  }
> = {};
const planTimes: Record<
  string,
  {
    meshMs: number;
    routerQpMs: number;
    ratio: number;
    meshRuns: number[];
    routerQpRuns: number[];
  }
> = {};

for (const { name, source } of PLAN_TIME_QUERIES) {
  if (ONLY_QUERIES && !ONLY_QUERIES.includes(name)) {
    continue;
  }
  const { operation, fragments } = parsePlanDoc(source);
  const meshRuns: number[] = [];
  const routerQpRuns: number[] = [];
  let lastPlan: ReturnType<typeof buildQueryPlan> | null = null;
  let lastQpPlan: { node?: PlanNode } | null = null;
  for (let run = 0; run < PLAN_TIME_RUNS; run++) {
    const meshStarted = performance.now();
    const plan = buildQueryPlan(schema, operation, fragments);
    meshRuns.push(performance.now() - meshStarted);
    if (plan.incomplete) {
      throw new Error(`${name} incomplete: ${plan.incompleteReasons}`);
    }
    lastPlan = plan;
    const qpStarted = performance.now();
    lastQpPlan = hiveRouterRustQp.plan(source, operation.name?.value ?? null, new Set(), 0) as {
      node?: PlanNode;
    };
    routerQpRuns.push(performance.now() - qpStarted);
  }
  const meshMs = meanMs(meshRuns);
  const routerQpMs = meanMs(routerQpRuns);
  planTimes[name] = {
    meshMs,
    routerQpMs,
    ratio: routerQpMs > 0 ? meshMs / routerQpMs : Number.NaN,
    meshRuns,
    routerQpRuns,
  };
  if (name !== 'medium' && lastPlan && lastQpPlan) {
    const backbone = countBackboneHops(lastPlan);
    const hiveRouterRustQpFetches = countHiveRouterRustQueryPlannerFetches(lastQpPlan);
    const qpQuality: QpPlanQuality = qpPlanQuality(lastQpPlan);
    queries[name] = {
      backbone,
      hiveRouterRustQp: hiveRouterRustQpFetches,
      ratio: hiveRouterRustQpFetches > 0 ? backbone / hiveRouterRustQpFetches : Number.NaN,
      meshSteps: meshPlanSteps(lastPlan),
      queryPlannerSteps: qpQuality.steps,
    };
  }
}

if (!ONLY_QUERIES) {
  const hopQueries: typeof queries = {};
  for (const name of Object.keys(QUERIES) as Array<keyof typeof QUERIES>) {
    hopQueries[name] = queries[name]!;
  }

  const payload = {
    generatedAt: new Date().toISOString(),
    queries: hopQueries,
    maxRatio: Math.max(...Object.values(hopQueries).map(q => q.ratio)),
  };
  writeFileSync(OUT, JSON.stringify(payload, null, 2));
  console.log(`wrote ${OUT}`);
  for (const [name, row] of Object.entries(hopQueries)) {
    console.log(
      `  ${name}: Stitching ${row.backbone} fetches / ${row.meshSteps} steps, Router QP ${row.hiveRouterRustQp} fetches / ${row.queryPlannerSteps} steps`,
    );
  }
}

const planTimePayload = {
  generatedAt: new Date().toISOString(),
  runs: PLAN_TIME_RUNS,
  queries: planTimes,
};

writeFileSync(OUT_PLAN_TIMES, JSON.stringify(planTimePayload, null, 2));
console.log(`wrote ${OUT_PLAN_TIMES}`);
for (const [name, row] of Object.entries(planTimes)) {
  console.log(
    `  ${name}: Mesh ${row.meshMs.toFixed(1)} ms / Router QP ${row.routerQpMs.toFixed(1)} ms (${row.ratio.toFixed(2)}x)`,
  );
}
