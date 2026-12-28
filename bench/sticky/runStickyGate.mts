/**
 * CI entry: build sticky PR comment body + regression list from Bench artifacts.
 *
 * Env:
 *   BENCH_ARTIFACTS_DIR   (default bench-artifacts): downloads of this run. The node
 *                         artifact holds the PR results and, in base/, the PR base
 *                         results from the same machine.
 *   PREVIOUS_DIR          (default previous-bench-artifacts)
 *   PREVIOUS_AVAILABLE    "true" | "false"
 *   BASE_BRANCH           branch the PR targets
 *   PREVIOUS_COMMIT_SHA / PREVIOUS_FIRST
 *   HEAD_SHA / RUN_ID / REPO
 *   OUT_BODY / OUT_REGRESSIONS / OUT_SNAPSHOT
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildResultsTable,
  compareStickySnapshots,
  measurementGaps,
  previousOnThisMachine,
  snapshotFromResults,
} from './gate.ts';
import { latestRows, loadRows, loadSides } from './results.ts';

function envFlag(name: string): boolean {
  return process.env[name] === 'true';
}

const artifactsDir = process.env.BENCH_ARTIFACTS_DIR || 'bench-artifacts';
const nodeDir = join(artifactsDir, 'bench-results-node');
const previousDir = join(
  process.env.PREVIOUS_DIR || 'previous-bench-artifacts',
  'bench-results-node',
);

const nodeRows = latestRows(loadRows(nodeDir));
const bunRows = latestRows(loadRows(join(artifactsDir, 'bench-results-bun')));

const { measurement, head, base } = loadSides(nodeDir);
const current = head ?? snapshotFromResults([], null);
const previousRun = envFlag('PREVIOUS_AVAILABLE') ? loadSides(previousDir) : null;
const previous = previousRun?.head
  ? previousOnThisMachine(previousRun.head, previousRun.base, base)
  : null;

const refs = {
  baseBranch: process.env.BASE_BRANCH || 'master',
  measurement,
  previousCommitSha: process.env.PREVIOUS_COMMIT_SHA || null,
  firstCommit: envFlag('PREVIOUS_FIRST') || !previous,
};

const table = buildResultsTable(nodeRows, bunRows);
const gate = compareStickySnapshots(current, { base, previous }, refs, table);
const gaps = measurementGaps(current, base, refs);
const failures = [...gaps, ...gate.regressions];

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
  ...(gaps.length
    ? [
        '**Not everything could be measured, so the gate fails:**',
        '',
        ...gaps.map(g => `- ${g}`),
        '',
      ]
    : []),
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
writeFileSync(outReg, failures.map(f => `${f}\n`).join(''));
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
      regressions: failures,
      refs,
    },
    null,
    2,
  ),
);

process.stdout.write(`has_regress=${failures.length ? 'true' : 'false'}\n`);
for (const failure of failures) {
  process.stderr.write(`${failure}\n`);
}
