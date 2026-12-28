/**
 * CI entry: check out, install and build the PR base commit in its own worktree,
 * so runRounds.mts can measure it next to the PR on the same machine.
 *
 * Env:
 *   BENCH_BASE_DIR  worktree to create. Keep it outside the repository: inside it,
 *                   a package missing on the base would resolve to the PR's copy.
 *   BENCH_BASE_SHA  (default: first parent of the checked out merge commit)
 *
 * A base that cannot be measured is recorded in the measurement file, which makes
 * the gate fail with the reason. The PR itself is still measured for the comment.
 */
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { BENCH_CODE_PATHSPECS, MEASUREMENT_FILE, type Measurement } from './measurement.ts';

const baseDir = process.env.BENCH_BASE_DIR;
if (!baseDir) {
  throw new Error('BENCH_BASE_DIR is required');
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function run(cwd: string, env: NodeJS.ProcessEnv, command: string, ...args: string[]): void {
  execFileSync(command, args, { cwd, stdio: 'inherit', env: { ...process.env, ...env } });
}

function group<T>(title: string, fn: () => T): T {
  console.log(`::group::${title}`);
  try {
    return fn();
  } finally {
    console.log('::endgroup::');
  }
}

/**
 * The pull request checkout is a merge commit: its first parent is the base the PR
 * would merge into, so the difference between the two sides is exactly the PR.
 */
function resolveBaseSha(): string {
  if (process.env.BENCH_BASE_SHA) {
    return git('.', 'rev-parse', `${process.env.BENCH_BASE_SHA}^{commit}`);
  }
  const [, ...parents] = git('.', 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ');
  if (parents.length !== 2) {
    throw new Error('the checkout is not a pull request merge commit');
  }
  return parents[0]!;
}

const measurement: Measurement = {};
let step = 'finding the base commit';
try {
  const headSha = (measurement.headSha = git('.', 'rev-parse', 'HEAD'));
  const baseSha = (measurement.baseSha = resolveBaseSha());

  step = `checking out base ${baseSha}`;
  rmSync(baseDir, { recursive: true, force: true });
  git('.', 'worktree', 'prune');
  git('.', 'worktree', 'add', '--detach', baseDir, baseSha);

  const changedPaths = (...pathspecs: string[]) =>
    git('.', 'diff', '--name-only', '--no-renames', '-z', baseSha, headSha, '--', ...pathspecs)
      .split('\0')
      .filter(Boolean);
  const benchCode = changedPaths(...BENCH_CODE_PATHSPECS);
  measurement.benchCode = benchCode.length ? 'pr' : 'same';
  measurement.lockfileChanged = changedPaths('yarn.lock').length > 0;

  step = `installing base ${baseSha}`;
  group('Install base', () => run(baseDir, {}, 'yarn', 'install', '--immutable'));
  step = `building base ${baseSha}`;
  group('Build base', () => run(baseDir, {}, 'yarn', 'build'));

  if (benchCode.length) {
    step = `putting the PR's benchmark code on base ${baseSha}`;
    const restoreFrom = (sha: string) =>
      git(baseDir, 'restore', `--source=${sha}`, '--staged', '--worktree', '--', ...benchCode);
    restoreFrom(headSha);
    try {
      group("Try the PR's benchmark code on base", () => {
        const env = {
          BENCH_DURATION: '100',
          BENCH_WARMUP_TIME: '0',
          BENCH_WARMUP_ITERATIONS: '1',
        };
        run(baseDir, env, 'yarn', 'bench');
        run(baseDir, env, 'yarn', 'node', '--import', 'tsx', 'bench/write-planning-large-hops.mts');
      });
    } catch {
      console.log("::warning::The PR's benchmark code does not run on the base commit.");
      restoreFrom(baseSha);
      measurement.benchCode = 'own';
    }
  }
} catch (error) {
  measurement.error = `${step} failed`;
  console.log(`::error::Cannot measure the PR base: ${step} failed`);
  console.error(error);
}
writeFileSync(MEASUREMENT_FILE, JSON.stringify(measurement, null, 2));
