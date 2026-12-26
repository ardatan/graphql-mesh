import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { startRegistry } from './fake-registry.mjs';
import { createWorkspace, repoRoot, stepsAfterBuild } from './fixtures.mjs';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const changesetBin = require.resolve('@changesets/cli/bin.js');
const SNAPSHOT = '-alpha-20261226002948-ed3c43a4823f93fec21f463027a1414d8450c23a';

test('alpha job skips the release branch and prepares manifests with build:snapshot', () => {
  const workflow = readFileSync(join(repoRoot, '.github/workflows/release.yml'), 'utf8');
  const alphaJob = workflow.slice(workflow.indexOf('\n  alpha:'), workflow.indexOf('\n  stable:'));
  assert.match(alphaJob, /github\.head_ref != 'changeset-release\/master'/);
  assert.match(alphaJob, /buildScript: build:snapshot\n/);
});

/** Same parsing as `extractPublishedPackages` in the-guild-org/changesets-snapshot-action. */
function packagesInSnapshotComment(stdout) {
  return stdout
    .split('\n')
    .map(line => line.match(/New tag:\s+(@[^/]+\/[^@]+|[^/]+)@([^\s]+)/))
    .filter(Boolean)
    .map(([, name, version]) => `${name}@${version}`)
    .sort();
}

/** Run the snapshot job commands that follow `changeset version --snapshot`. */
async function publishSnapshot(t, packages) {
  const root = createWorkspace(t, packages);
  const registry = await startRegistry(t);
  const options = { cwd: root, env: registry.env };
  for (const script of stepsAfterBuild('build:snapshot')) {
    await execFileAsync(process.execPath, [script], options);
  }
  const { stdout } = await execFileAsync(
    process.execPath,
    [changesetBin, 'publish', '--no-git-tag', '--tag', 'alpha'],
    options,
  );
  return {
    uploaded: Object.fromEntries(registry.uploads.map(({ manifest }) => [manifest.name, manifest])),
    commented: packagesInSnapshotComment(stdout),
  };
}

test('snapshot publish uploads only snapshots, without workspace ranges', async t => {
  const { uploaded, commented } = await publishSnapshot(t, {
    delegate: { version: '14.0.8' },
    stitch: {
      version: `12.0.18${SNAPSHOT}`,
      dependencies: { '@fixture/delegate': 'workspace:*', '@fixture/wrap': 'workspace:*' },
    },
    wrap: {
      version: `12.0.10${SNAPSHOT}`,
      dependencies: { '@fixture/delegate': 'workspace:*' },
    },
  });
  assert.deepEqual(Object.keys(uploaded).sort(), ['@fixture/stitch', '@fixture/wrap']);
  assert.deepEqual(uploaded['@fixture/wrap'].dependencies, { '@fixture/delegate': '^14.0.8' });
  assert.deepEqual(uploaded['@fixture/stitch'].dependencies, {
    '@fixture/delegate': '^14.0.8',
    '@fixture/wrap': `^12.0.10${SNAPSHOT}`,
  });
  assert.deepEqual(commented, [
    `@fixture/stitch@12.0.18${SNAPSHOT}`,
    `@fixture/wrap@12.0.10${SNAPSHOT}`,
  ]);
});

test('snapshot publish uploads nothing for a release commit without snapshots', async t => {
  const { uploaded, commented } = await publishSnapshot(t, {
    delegate: { version: '14.0.8' },
    wrap: { version: '12.0.9', dependencies: { '@fixture/delegate': 'workspace:*' } },
  });
  assert.deepEqual(uploaded, {});
  assert.deepEqual(commented, []);
});
