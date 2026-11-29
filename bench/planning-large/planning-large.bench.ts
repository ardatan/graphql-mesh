/**
 * Planning-large plan-quality + plan-speed benches (80-subgraph ecommerce fixture).
 *
 * - Hz: Mesh `buildStitchPlan` vs Hive Router Rust query planner (`plan` only).
 * - Hop sidecar: `bench/planning-large-hops.json` for sticky plan-quality ratios
 *   (separate from Hz sticky; unit fold-gates remain the authority for CI asserts).
 *
 * Fixture shared with `packages/federation/tests/backbone/fold-gates.test.ts`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Kind, parse } from 'graphql';
import {
  buildStitchPlan,
  collectExecutableHops,
  type StitchPlanNode,
} from '@graphql-tools/stitch';
import { getStitchedSchemaFromSupergraphSdl } from '@graphql-tools/federation';
import { bench, describe, expect } from 'vitest';
import { benchConfig } from '../benchConfig';
import { QUERIES } from '../../packages/federation/tests/fixtures/planning-large/queries.js';

const FIXTURE_DIR = join(
  process.cwd(),
  'packages/federation/tests/fixtures/planning-large',
);
const PLANNING_LARGE_SDL = readFileSync(join(FIXTURE_DIR, 'supergraph.graphql'), 'utf8');
const HOPS_OUT = join(process.cwd(), 'bench/planning-large-hops.json');

const QUERY_NAMES = Object.keys(QUERIES) as Array<keyof typeof QUERIES>;

function countBackboneHttp(root: StitchPlanNode): number {
  const hops: Parameters<typeof collectExecutableHops>[1] = [];
  collectExecutableHops(root, hops, {});
  return hops.filter(h => h.kind === 'Fetch' || h.kind === 'BatchFetch').length;
}

function countHiveRouterRustQueryPlannerFetches(plan: { node?: unknown }): number {
  let fetches = 0;
  const walk = (n: any) => {
    if (!n || typeof n !== 'object') return;
    if (n.kind === 'Fetch' || n.kind === 'BatchFetch') fetches++;
    for (const v of Object.values(n)) {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') walk(v);
    }
  };
  walk(plan.node);
  return fetches;
}

/** Same band as unit fold-gates. */
function hiveRouterRustQueryPlannerBandCeiling(hiveRouterRustQpFetches: number): number {
  return Math.ceil(hiveRouterRustQpFetches * 1.15) + 2;
}

describe('planning-large', async () => {
  const { QueryPlanner } = await import('@graphql-hive/router-query-planner');
  const schema = getStitchedSchemaFromSupergraphSdl({
    supergraphSdl: PLANNING_LARGE_SDL,
  });
  const hiveRouterRustQp = new QueryPlanner(PLANNING_LARGE_SDL);

  const prepared = QUERY_NAMES.map(name => {
    const source = QUERIES[name].replaceAll('__ID__', '1');
    const document = parse(source);
    const operation = document.definitions.find(d => d.kind === Kind.OPERATION_DEFINITION)!;
    const opName = operation.name?.value ?? null;
    return { name, source, document, operation, opName };
  });

  // Plan-quality sidecar (once): hop counts for sticky comment / absolute band gate.
  const hops: Record<
    string,
    {
      backbone: number;
      hiveRouterRustQp: number;
      ceiling: number;
      ratio: number;
    }
  > = {};
  for (const q of prepared) {
    const plan = buildStitchPlan(schema, q.operation, {});
    expect(plan.incomplete).toBe(false);
    const backbone = countBackboneHttp(plan.root);
    const hivePlan = hiveRouterRustQp.plan(q.source, q.opName, new Set(), 0);
    const hiveRouterRustQpFetches = countHiveRouterRustQueryPlannerFetches(hivePlan);
    const ceiling = hiveRouterRustQueryPlannerBandCeiling(hiveRouterRustQpFetches);
    hops[q.name] = {
      backbone,
      hiveRouterRustQp: hiveRouterRustQpFetches,
      ceiling,
      ratio: hiveRouterRustQpFetches > 0 ? backbone / hiveRouterRustQpFetches : Number.NaN,
    };
  }
  writeFileSync(
    HOPS_OUT,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        queries: hops,
        maxRatio: Math.max(...Object.values(hops).map(h => h.ratio)),
      },
      null,
      2,
    ),
  );

  let meshCursor = 0;
  bench(
    'planning-large Mesh plan',
    () => {
      const q = prepared[meshCursor++ % prepared.length]!;
      const plan = buildStitchPlan(schema, q.operation, {});
      if (plan.incomplete) {
        throw new Error(`${q.name} incomplete: ${plan.incompleteReasons}`);
      }
    },
    benchConfig,
  );

  let hiveCursor = 0;
  bench(
    'planning-large Hive Router QP plan',
    () => {
      const q = prepared[hiveCursor++ % prepared.length]!;
      hiveRouterRustQp.plan(q.source, q.opName, new Set(), 0);
    },
    benchConfig,
  );
});
