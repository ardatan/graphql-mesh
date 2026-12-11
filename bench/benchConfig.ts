import type { BenchCompareOptions } from 'vitest';

function envNum(name: string): number | undefined {
  const raw = process.env[name];
  if (raw == null || raw === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

const isCI = process.env.CI === 'true' || process.env.CI === '1';

const duration = envNum('BENCH_DURATION') ?? (isCI ? 30_000 : 3_000);
const warmupTime = envNum('BENCH_WARMUP_TIME') ?? (isCI ? 5_000 : 300);
const warmupIterations = envNum('BENCH_WARMUP_ITERATIONS') ?? (isCI ? 10 : 3);

/**
 * Entity reuse for fair Mesh vs Hive Router QP sticky comparisons.
 *
 * Every Router QP call site in this repo should pass the same policy:
 * - Mesh stitch / backbone: always on for queries (see entityReuseAllowed).
 * - In-process Router QP bench: `createUnifiedGraphHandler({ entityReuse: true })`.
 * - Hive GW w/ Router QP bench: `HIVE_ROUTER_RUNTIME_ENTITY_REUSE=1` (Gateway #2816).
 * - fold-gates + planning-large hop sidecar: `new QueryPlanner(sdl, ROUTER_QP_OPTIONS)`
 *   from `packages/federation/tests/fixtures/routerQpOptions.ts`.
 * - Hive GW w/ Stitching: Mesh stitch path (reuse already on).
 * - Apollo Gateway: no Hive-style entity reuse; left unchanged.
 */
export const ENTITY_REUSE_ENABLED = true;

/** Vitest bench run options (ported from Hive Gateway `@internal/testing`). */
export const benchConfig: BenchCompareOptions = {
  time: duration,
  warmupTime,
  warmupIterations,
  throws: true,
};
