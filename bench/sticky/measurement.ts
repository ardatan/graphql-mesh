/**
 * Shared shape and pure helpers for the same-machine comparison: the PR base
 * commit and the PR are measured in one job, in alternating rounds.
 */
import type { BenchPart } from './gate.ts';

/** Written next to the head results, read by the sticky gate. */
export const MEASUREMENT_FILE = 'bench/measurement.json';

/** Base results live here inside the PR checkout, so one artifact carries both sides. */
export const BASE_RESULTS_DIR = 'bench/base';

export const HOPS_FILE = 'planning-large-hops.json';
export const PLAN_TIMES_FILE = 'planning-large-plan-times.json';

/**
 * Files that define the workload rather than the product. When they differ, both
 * sides should still run the same ones, so the PR's copies are put on the base.
 * `bench/sticky` only orchestrates and compares, and always runs from the PR.
 */
export const BENCH_CODE_PATHSPECS = [
  'bench',
  ':(exclude)bench/sticky',
  ':(exclude)bench/README.md',
  'vitest.bench.config.mts',
  'packages/federation/tests/fixtures',
  'e2e/utils',
];

export type BenchCode =
  /** Identical on both commits. */
  | 'same'
  /** Differs; the base ran the PR's copy. */
  | 'pr'
  /** Differs, and the PR's copy does not run on the base: each side ran its own. */
  | 'own';

export type Measurement = {
  baseSha?: string;
  headSha?: string;
  benchCode?: BenchCode;
  lockfileChanged?: boolean;
  /** Completed rounds per side. Absent until every round has finished. */
  rounds?: number;
  /** Parts that were over a limit after `rounds` and continued to this many rounds. */
  confirmed?: { parts: BenchPart[]; rounds: number };
  /** Why there is no valid comparison. */
  error?: string;
};

export type Side = 'base' | 'head';

/**
 * base-head, head-base, base-head, ... so that a runner which steadily speeds up
 * or slows down during the job affects both sides equally.
 */
export function sidesForRound(round: number): Side[] {
  return round % 2 === 1 ? ['base', 'head'] : ['head', 'base'];
}

/** The reason the measurement cannot be compared, or null when it is complete. */
export function measurementProblem(measurement: Measurement | null): string | null {
  if (!measurement) {
    return 'the bench job left no measurement';
  }
  if (measurement.error) {
    return measurement.error;
  }
  if (!measurement.rounds) {
    return 'the bench job stopped before every round finished';
  }
  return null;
}
