/**
 * Hop-count and cold plan-time sidecar for Bench sticky (visibility + gate).
 *
 * Same fixture as unit fold-gates. Sticky fails if Mesh hops > master hops or
 * Mesh hops > reference planner hops (strict). Plan time is a separate sidecar:
 * two timed runs after a warmup, mean milliseconds, lower is better.
 *
 * The reference planner uses {@link ROUTER_QP_OPTIONS} (`entityReuse: true`),
 * same as fold-gates and the federation benches (`ENTITY_REUSE_ENABLED` in benchConfig).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Kind, parse, type FragmentDefinitionNode, type OperationDefinitionNode } from 'graphql';
import { getStitchedSchemaFromSupergraphSdl } from '@graphql-tools/federation';
import { buildStitchPlan, collectExecutableHops, type StitchPlanNode } from '@graphql-tools/stitch';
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

function countBackboneHttp(root: StitchPlanNode): number {
  const hops: Parameters<typeof collectExecutableHops>[1] = [];
  collectExecutableHops(root, hops, {});
  return hops.filter(h => h.kind === 'Fetch' || h.kind === 'BatchFetch').length;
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
buildStitchPlan(schema, warmup.operation, warmup.fragments);
hiveRouterRustQp.plan(warmupSource, 'Warm', new Set(), 0);

const queries: Record<string, { backbone: number; hiveRouterRustQp: number; ratio: number }> = {};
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
  const { operation, fragments } = parsePlanDoc(source);
  const meshRuns: number[] = [];
  const routerQpRuns: number[] = [];
  let lastPlan: ReturnType<typeof buildStitchPlan> | null = null;
  let lastQpPlan: { node?: unknown } | null = null;
  for (let run = 0; run < PLAN_TIME_RUNS; run++) {
    const meshStarted = performance.now();
    const plan = buildStitchPlan(schema, operation, fragments);
    meshRuns.push(performance.now() - meshStarted);
    if (plan.incomplete) {
      throw new Error(`${name} incomplete: ${plan.incompleteReasons}`);
    }
    lastPlan = plan;
    const qpStarted = performance.now();
    lastQpPlan = hiveRouterRustQp.plan(source, operation.name?.value ?? null, new Set(), 0);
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
    const backbone = countBackboneHttp(lastPlan.root);
    const hiveRouterRustQpFetches = countHiveRouterRustQueryPlannerFetches(lastQpPlan);
    queries[name] = {
      backbone,
      hiveRouterRustQp: hiveRouterRustQpFetches,
      ratio: hiveRouterRustQpFetches > 0 ? backbone / hiveRouterRustQpFetches : Number.NaN,
    };
  }
}

const hopQueries: typeof queries = {};
for (const name of Object.keys(QUERIES) as Array<keyof typeof QUERIES>) {
  hopQueries[name] = queries[name]!;
}

const payload = {
  generatedAt: new Date().toISOString(),
  queries: hopQueries,
  maxRatio: Math.max(...Object.values(hopQueries).map(q => q.ratio)),
};

const planTimePayload = {
  generatedAt: new Date().toISOString(),
  runs: PLAN_TIME_RUNS,
  queries: planTimes,
};

writeFileSync(OUT, JSON.stringify(payload, null, 2));
writeFileSync(OUT_PLAN_TIMES, JSON.stringify(planTimePayload, null, 2));
console.log(`wrote ${OUT}`);
for (const [name, row] of Object.entries(hopQueries)) {
  console.log(`  ${name}: Mesh ${row.backbone} / Hive Router QP ${row.hiveRouterRustQp}`);
}
console.log(`wrote ${OUT_PLAN_TIMES}`);
for (const [name, row] of Object.entries(planTimes)) {
  console.log(
    `  ${name}: Mesh ${row.meshMs.toFixed(1)} ms / Router QP ${row.routerQpMs.toFixed(1)} ms (${row.ratio.toFixed(2)}x)`,
  );
}
