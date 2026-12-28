/**
 * CI entry: measure the PR base and the PR in alternating rounds on this machine.
 * Every measurement is a fresh process.
 *
 * Env:
 *   BENCH_BASE_DIR    worktree made by prepareBase.mts
 *   BENCH_DURATION    milliseconds per in-process benchmark; HTTP ones get twice that
 *   BENCH_ROUNDS      rounds per side
 *   BENCH_MAX_ROUNDS  when a timing is over its limit after BENCH_ROUNDS, continue that
 *                     part up to this many and judge all its rounds together, so that
 *                     noise has to persist before it fails the gate
 *
 * PR results go to bench/, base results to bench/base/, with the same file names.
 * A base that fails is recorded for the gate; a PR that fails also fails this job.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { partsOverLimit, type BenchPart, type PlanningLargePlanTimes } from './gate.ts';
import {
  BASE_RESULTS_DIR,
  HOPS_FILE,
  MEASUREMENT_FILE,
  PLAN_TIMES_FILE,
  sidesForRound,
  type Measurement,
  type Side,
} from './measurement.ts';
import { loadSides, mergePlanTimes, RESULTS_RUN_FILE } from './results.ts';

function positiveInteger(name: string): number {
  const value = Number(process.env[name]);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

const baseDir = process.env.BENCH_BASE_DIR;
if (!baseDir) {
  throw new Error('BENCH_BASE_DIR is required');
}
const duration = positiveInteger('BENCH_DURATION');
const minRounds = positiveInteger('BENCH_ROUNDS');
const maxRounds = positiveInteger('BENCH_MAX_ROUNDS');

/**
 * These plan in a fraction of a second, so JIT and GC timing moves them several
 * percent from process to process. Time them in extra processes, which are cheap.
 */
const SHORT_PLAN_QUERIES = 'medium,checkout,order_history';
const SHORT_PLAN_PROCESSES = { measure: 3, confirm: 5 };

const measurement: Measurement = JSON.parse(readFileSync(MEASUREMENT_FILE, 'utf8'));
const checkoutDir: Record<Side, string> = { base: baseDir, head: process.cwd() };
const resultsDir: Record<Side, string> = { base: BASE_RESULTS_DIR, head: 'bench' };
const planTimes: Record<Side, PlanningLargePlanTimes[]> = { base: [], head: [] };

function saveMeasurement(): void {
  writeFileSync(MEASUREMENT_FILE, JSON.stringify(measurement, null, 2));
}

/** Runs a yarn command that must write `file` in the checkout's bench directory. */
function produce(side: Side, file: string, args: string[], env: NodeJS.ProcessEnv): string {
  const cwd = checkoutDir[side];
  const path = join(cwd, 'bench', file);
  // A leftover file must not pass for this run's result.
  rmSync(path, { force: true });
  execFileSync('yarn', args, { cwd, stdio: 'inherit', env: { ...process.env, ...env } });
  readFileSync(path);
  return path;
}

function runSuite(side: Side, round: number, part: BenchPart, dir: string, ms: number): void {
  const results = produce(side, 'results.json', ['bench', `bench/${dir}/`], {
    BENCH_DURATION: String(ms),
  });
  copyFileSync(results, join(resultsDir[side], `results-run-${round}-${part}.json`));
}

function timePlans(side: Side, env: NodeJS.ProcessEnv = {}): void {
  const args = ['node', '--import', 'tsx', 'bench/write-planning-large-hops.mts'];
  planTimes[side].push(JSON.parse(readFileSync(produce(side, PLAN_TIMES_FILE, args, env), 'utf8')));
}

/** Rewrites the result after every process; the last one covers them all. */
function savePlanTimes(side: Side): void {
  writeFileSync(
    join(resultsDir[side], PLAN_TIMES_FILE),
    JSON.stringify(mergePlanTimes(planTimes[side]), null, 2),
  );
}

type Step = (side: Side, round: number) => void;

const timeAllPlans: Step = side => {
  timePlans(side);
  if (side === 'base') {
    copyFileSync(join(baseDir, 'bench', HOPS_FILE), join(resultsDir.base, HOPS_FILE));
  }
  savePlanTimes(side);
};
const timeShortPlans: Step = side => {
  timePlans(side, { BENCH_PLAN_TIME_QUERIES: SHORT_PLAN_QUERIES });
  savePlanTimes(side);
};

/**
 * The steps of one round of a part. Both sides take a step before the next one
 * starts: the speed of a runner drifts within a minute, so timing all processes of
 * one side in a row would compare two moments instead of two commits.
 */
const PARTS: Record<BenchPart, (round: number) => Step[]> = {
  federation: () => [(side, round) => runSuite(side, round, 'federation', 'federation', duration)],
  gateway: () => [
    (side, round) => runSuite(side, round, 'gateway', 'federation-example', 2 * duration),
  ],
  plans: round => [
    timeAllPlans,
    ...Array<Step>(
      round > minRounds ? SHORT_PLAN_PROCESSES.confirm : SHORT_PLAN_PROCESSES.measure,
    ).fill(timeShortPlans),
  ],
};

function runStep(step: Step, side: Side, round: number, part: BenchPart): void {
  if (side === 'base' && measurement.error) {
    return;
  }
  console.log(`::group::Round ${round}: ${part}, ${side}`);
  try {
    step(side, round);
  } catch (error) {
    measurement.error = `measuring the ${side === 'base' ? 'base commit' : 'PR'} failed (${part}, round ${round})`;
    saveMeasurement();
    console.log(`::error::Bench comparison stopped: ${measurement.error}`);
    if (side === 'head') {
      throw error;
    }
    console.error(error);
  } finally {
    console.log('::endgroup::');
  }
}

function runRounds(from: number, to: number, parts: BenchPart[]): void {
  for (let round = from; round <= to; round++) {
    for (const part of parts) {
      for (const [index, step] of PARTS[part](round).entries()) {
        for (const side of sidesForRound(round + index)) {
          runStep(step, side, round, part);
        }
      }
    }
  }
}

rmSync(BASE_RESULTS_DIR, { recursive: true, force: true });
for (const file of readdirSync(resultsDir.head)) {
  if (RESULTS_RUN_FILE.test(file)) {
    rmSync(join(resultsDir.head, file));
  }
}
mkdirSync(BASE_RESULTS_DIR, { recursive: true });

runRounds(1, minRounds, ['federation', 'gateway', 'plans']);
if (!measurement.error) {
  measurement.rounds = minRounds;
  saveMeasurement();
  const { head, base } = loadSides('bench');
  const parts = head && base ? partsOverLimit(head, base) : [];
  if (parts.length && maxRounds > minRounds) {
    console.log(`Over the limit after ${minRounds} rounds, measuring again: ${parts.join(', ')}`);
    delete measurement.rounds;
    runRounds(minRounds + 1, maxRounds, parts);
    measurement.rounds = minRounds;
    measurement.confirmed = { parts, rounds: maxRounds };
  }
}
saveMeasurement();
