/**
 * CI entry: build sticky PR comment body + regression list from Bench artifacts.
 *
 * Env:
 *   BENCH_ARTIFACTS_DIR   (default bench-artifacts) — current PR downloads
 *   BASELINE_DIR          (default baseline-bench-artifacts)
 *   PREVIOUS_DIR          (default previous-bench-artifacts)
 *   BASELINE_AVAILABLE / PREVIOUS_AVAILABLE — "true" | "false"
 *   BASELINE_BRANCH / BASELINE_REQUESTED / BASELINE_FALLBACK
 *   PREVIOUS_COMMIT_SHA / PREVIOUS_FIRST
 *   HEAD_SHA / RUN_ID / REPO
 *   OUT_BODY / OUT_REGRESSIONS / OUT_SNAPSHOT
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildResultsTable,
  compareStickySnapshots,
  rowsFromResultsJson,
  snapshotFromResults,
  type PlanningLargeHops,
  type PlanningLargePlanTimes,
  type StickySnapshot,
} from './gate.ts';

function envFlag(name: string): boolean {
  return process.env[name] === 'true';
}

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

function loadHops(dir: string, runner: string): PlanningLargeHops | null {
  const raw = readJson(join(dir, `bench-results-${runner}`, 'planning-large-hops.json'));
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const q = (raw as { queries?: PlanningLargeHops['queries'] }).queries;
  if (!q) {
    return null;
  }
  return raw as PlanningLargeHops;
}

function loadPlanTimes(dir: string, runner: string): PlanningLargePlanTimes | null {
  const raw = readJson(join(dir, `bench-results-${runner}`, 'planning-large-plan-times.json'));
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const q = (raw as { queries?: PlanningLargePlanTimes['queries'] }).queries;
  if (!q) {
    return null;
  }
  return raw as PlanningLargePlanTimes;
}

function loadResultsRepeats(dir: string, runner: string): unknown[] {
  const base = join(dir, `bench-results-${runner}`);
  if (!existsSync(base)) {
    return [];
  }
  const repeats: unknown[] = [];
  const names = readdirSync(base);
  // Numbered repeats are the measurement. results.json is a copy of the last
  // repeat and is only a fallback for older artifacts that have no numbered files.
  const numbered = names.filter(f => /^results-run-\d+\.json$/.test(f)).sort();
  const files = numbered.length ? numbered : names.filter(f => f === 'results.json');
  for (const f of files) {
    const raw = readJson(join(base, f));
    if (raw) {
      repeats.push(raw);
    }
  }
  return repeats;
}

function loadPeerSnapshot(dir: string, available: boolean): StickySnapshot | null {
  if (!available) {
    return null;
  }
  const repeats = loadResultsRepeats(dir, 'node');
  if (!repeats.length) {
    // Single results.json layout from older artifacts
    const single = readJson(join(dir, 'bench-results-node', 'results.json'));
    if (!single) {
      return null;
    }
    return snapshotFromResults([single], loadHops(dir, 'node'), loadPlanTimes(dir, 'node'));
  }
  return snapshotFromResults(repeats, loadHops(dir, 'node'), loadPlanTimes(dir, 'node'));
}

const artifactsDir = process.env.BENCH_ARTIFACTS_DIR || 'bench-artifacts';
const baselineDir = process.env.BASELINE_DIR || 'baseline-bench-artifacts';
const previousDir = process.env.PREVIOUS_DIR || 'previous-bench-artifacts';

if (!existsSync(artifactsDir)) {
  const body = '### 📊 Federation / stitch benches\n\n_No bench artifacts uploaded._\n';
  writeFileSync(process.env.OUT_BODY || 'bench-sticky-body.md', body);
  writeFileSync(process.env.OUT_REGRESSIONS || 'bench-ratio-regressions.txt', '');
  process.stdout.write('has_regress=false\n');
  process.exit(0);
}

const nodeRepeats = loadResultsRepeats(artifactsDir, 'node');
const bunRepeats = loadResultsRepeats(artifactsDir, 'bun');
const nodeRows = nodeRepeats.length
  ? rowsFromResultsJson(nodeRepeats[nodeRepeats.length - 1]!)
  : [];
const bunRows = bunRepeats.length ? rowsFromResultsJson(bunRepeats[bunRepeats.length - 1]!) : [];

const current = snapshotFromResults(
  nodeRepeats,
  loadHops(artifactsDir, 'node'),
  loadPlanTimes(artifactsDir, 'node'),
);
const base = loadPeerSnapshot(baselineDir, envFlag('BASELINE_AVAILABLE'));
const previous = loadPeerSnapshot(previousDir, envFlag('PREVIOUS_AVAILABLE'));

const refs = {
  baseBranch: process.env.BASELINE_BRANCH || 'master',
  baseRequested: process.env.BASELINE_REQUESTED || process.env.BASELINE_BRANCH || 'master',
  baseFallback: envFlag('BASELINE_FALLBACK'),
  previousCommitSha: process.env.PREVIOUS_COMMIT_SHA || null,
  firstCommit: envFlag('PREVIOUS_FIRST') || !previous,
};

const table = buildResultsTable(nodeRows, bunRows);
const gate = compareStickySnapshots(current, { base, previous }, refs, table);

const headSha = process.env.HEAD_SHA || '';
const short = headSha ? headSha.slice(0, 7) : 'unknown';
const repo = process.env.REPO || '';
const runId = process.env.RUN_ID || '';
const runLink =
  repo && runId ? ` · [workflow run](https://github.com/${repo}/actions/runs/${runId})` : '';

const body = [
  '### 📊 Federation / stitch benches',
  '',
  `Commit \`${short}\`${runLink}`,
  '',
  gate.sections.table.trim(),
  gate.sections.ratioBlock,
  gate.sections.vsBase,
  gate.sections.vsPrevious,
  gate.sections.hopsBlock,
  gate.sections.stepsBlock,
  gate.sections.planTimesBlock,
  gate.sections.notes,
  '',
  '_Updated by the Bench workflow (sticky)._',
  '',
].join('\n');

const outBody = process.env.OUT_BODY || 'bench-sticky-body.md';
const outReg = process.env.OUT_REGRESSIONS || 'bench-ratio-regressions.txt';
const outSnap = process.env.OUT_SNAPSHOT || 'bench/sticky-snapshot.json';
writeFileSync(outBody, body);
writeFileSync(outReg, gate.regressions.join('\n') + (gate.regressions.length ? '\n' : ''));
mkdirSync(join(outSnap, '..'), { recursive: true });
writeFileSync(
  outSnap,
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      commitSha: headSha || undefined,
      ratios: current.ratios,
      ratioVariance: current.ratioVariance,
      hops: current.hops,
      planTimes: current.planTimes ?? null,
      regressions: gate.regressions,
      refs,
    },
    null,
    2,
  ),
);

process.stdout.write(`has_regress=${gate.regressions.length ? 'true' : 'false'}\n`);
if (gate.regressions.length) {
  for (const r of gate.regressions) {
    process.stderr.write(`${r}\n`);
  }
}
