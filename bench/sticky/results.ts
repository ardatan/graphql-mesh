/** Read bench result files back into a {@link StickySnapshot} per side. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
  fastestQuarterMean,
  poolApolloGateway,
  rowsFromResultsJson,
  snapshotFromRows,
  type BenchRow,
  type PlanningLargeHops,
  type PlanningLargePlanTimes,
  type StickyPlanTimeQuery,
  type StickySnapshot,
} from './gate.ts';
import {
  BASE_RESULTS_DIR,
  HOPS_FILE,
  MEASUREMENT_FILE,
  measurementProblem,
  PLAN_TIMES_FILE,
  type Measurement,
} from './measurement.ts';

function readJson(path: string): unknown | null {
  if (!existsSync(path)) {
    return null;
  }
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

/** A planning-large sidecar, or null when it is missing or has no queries. */
function loadSidecar<T extends { queries: unknown }>(dir: string, file: string): T | null {
  const raw = readJson(join(dir, file)) as T | null;
  return raw && typeof raw === 'object' && raw.queries ? raw : null;
}

/** `results-run-<round>-<part>.json`, or `results-run-<n>.json` for a run of all suites. */
export const RESULTS_RUN_FILE = /^results-run-\d+(-\w+)?\.json$/;

/** The rows of every result file of one side, in the order they were measured. */
export function loadRows(dir: string): BenchRow[][] {
  if (!existsSync(dir)) {
    return [];
  }
  const names = readdirSync(dir);
  // Numbered runs are the measurement. results.json is a copy of the last run and is
  // only a fallback for older artifacts that have no numbered files.
  const numbered = names.filter(f => RESULTS_RUN_FILE.test(f)).sort();
  const files = numbered.length ? numbered : names.filter(f => f === 'results.json');
  return files.map(f => rowsFromResultsJson(readJson(join(dir, f))));
}

/** The newest row of every benchmark. A confirming round has only some of them. */
export function latestRows(runs: BenchRow[][]): BenchRow[] {
  return [...new Map(runs.flat().map(row => [`${row.suite}::${row.name}`, row])).values()];
}

/** What one node bench artifact measured. `base` is null unless that is complete. */
export function loadSides(dir: string): {
  measurement: Measurement | null;
  head: StickySnapshot | null;
  base: StickySnapshot | null;
} {
  const measurement = readJson(join(dir, basename(MEASUREMENT_FILE))) as Measurement | null;
  const baseDir = join(dir, basename(BASE_RESULTS_DIR));
  const headRows = loadRows(dir);
  const baseRows = measurementProblem(measurement) ? [] : loadRows(baseDir);
  if (baseRows.length && !measurement?.lockfileChanged && measurement?.benchCode !== 'own') {
    poolApolloGateway(headRows, baseRows);
  }
  const snapshot = (rows: BenchRow[][], from: string) =>
    rows.length
      ? snapshotFromRows(
          rows,
          loadSidecar<PlanningLargeHops>(from, HOPS_FILE),
          loadSidecar<PlanningLargePlanTimes>(from, PLAN_TIMES_FILE),
        )
      : null;
  return { measurement, head: snapshot(headRows, dir), base: snapshot(baseRows, baseDir) };
}

/**
 * Plan time per query over all sidecar processes, keeping every timed run.
 * A process may have timed only some of the queries.
 */
export function mergePlanTimes(processes: PlanningLargePlanTimes[]): PlanningLargePlanTimes {
  const queries: Record<string, StickyPlanTimeQuery> = {};
  for (const name of new Set(processes.flatMap(p => Object.keys(p.queries)))) {
    const rows = processes.flatMap(p => p.queries[name] ?? []);
    const meshMs = fastestQuarterMean(rows.map(row => row.meshMs));
    const routerQpMs = fastestQuarterMean(rows.map(row => row.routerQpMs));
    queries[name] = {
      meshMs,
      routerQpMs,
      ratio: routerQpMs > 0 ? meshMs / routerQpMs : Number.NaN,
      meshRuns: rows.flatMap(row => row.meshRuns ?? []),
      routerQpRuns: rows.flatMap(row => row.routerQpRuns ?? []),
    };
  }
  return { queries };
}
