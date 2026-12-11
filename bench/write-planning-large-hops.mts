/**
 * Hop-count sidecar for Bench sticky (visibility + gate).
 *
 * Same fixture as unit fold-gates — no plan-time Hz. Sticky fails if Mesh hops
 * > master hops or Mesh hops > Hive Router QP hops (strict mesh <= qp).
 *
 * Hive Router QP uses {@link ROUTER_QP_OPTIONS} (`entityReuse: true`), same as
 * fold-gates and the federation benches (`ENTITY_REUSE_ENABLED` in benchConfig).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Kind, parse } from 'graphql';
import { getStitchedSchemaFromSupergraphSdl } from '@graphql-tools/federation';
import { buildStitchPlan, collectExecutableHops, type StitchPlanNode } from '@graphql-tools/stitch';
import { QUERIES } from '../packages/federation/tests/fixtures/planning-large/queries.js';
import { ROUTER_QP_OPTIONS } from '../packages/federation/tests/fixtures/routerQpOptions.js';

const FIXTURE_DIR = join(process.cwd(), 'packages/federation/tests/fixtures/planning-large');
const SDL = readFileSync(join(FIXTURE_DIR, 'supergraph.graphql'), 'utf8');
const OUT = join(process.cwd(), 'bench/planning-large-hops.json');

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

const queries: Record<string, { backbone: number; hiveRouterRustQp: number; ratio: number }> = {};

for (const name of Object.keys(QUERIES) as Array<keyof typeof QUERIES>) {
  const source = QUERIES[name].replaceAll('__ID__', '1');
  const document = parse(source);
  const operation = document.definitions.find(d => d.kind === Kind.OPERATION_DEFINITION)!;
  const plan = buildStitchPlan(schema, operation, {});
  if (plan.incomplete) {
    throw new Error(`${name} incomplete: ${plan.incompleteReasons}`);
  }
  const backbone = countBackboneHttp(plan.root);
  const hivePlan = hiveRouterRustQp.plan(source, operation.name?.value ?? null, new Set(), 0);
  const hiveRouterRustQpFetches = countHiveRouterRustQueryPlannerFetches(hivePlan);
  queries[name] = {
    backbone,
    hiveRouterRustQp: hiveRouterRustQpFetches,
    ratio: hiveRouterRustQpFetches > 0 ? backbone / hiveRouterRustQpFetches : Number.NaN,
  };
}

const payload = {
  generatedAt: new Date().toISOString(),
  queries,
  maxRatio: Math.max(...Object.values(queries).map(q => q.ratio)),
};

writeFileSync(OUT, JSON.stringify(payload, null, 2));
console.log(`wrote ${OUT}`);
for (const [name, row] of Object.entries(queries)) {
  console.log(`  ${name}: Mesh ${row.backbone} / Hive Router QP ${row.hiveRouterRustQp}`);
}
