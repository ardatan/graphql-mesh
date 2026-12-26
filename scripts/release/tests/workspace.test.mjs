import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { changedPublicPackages, collectReleasePackages } from '../workspace.mjs';
import {
  createFakeRelease,
  createReleaseRepo10320,
  SNAPSHOT_COMMIT_10320,
} from './fake-release.mjs';

test('collectReleasePackages rejects the #10320 rerun, where snapshot versions looked published', async () => {
  const { all, cwd, head } = createReleaseRepo10320();
  const release = createFakeRelease({
    chunks: [],
    staged: all,
    readableAfterMs: 0,
    manifests: { '@graphql-tools/wrap@12.0.9': { gitHead: SNAPSHOT_COMMIT_10320 } },
    head,
  });
  await assert.rejects(
    collectReleasePackages({ cwd, ...release }),
    /1 version\(s\)[\s\S]*@graphql-tools\/wrap@12\.0\.9: published from commit ed3c43a4/,
  );
});

test('changedPublicPackages returns only versions bumped on HEAD', () => {
  const root = mkdtempSync(join(tmpdir(), 'mesh-release-packages-'));
  mkdirSync(join(root, 'packages', 'cli'), { recursive: true });
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ name: 'root', private: true, workspaces: ['packages/*'] }),
  );
  writeFileSync(
    join(root, 'packages', 'cli', 'package.json'),
    JSON.stringify({ name: '@graphql-mesh/cli', version: '0.104.6' }),
  );
  execFileSync('git', ['init'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'mesh@example.com'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'Mesh'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: root });
  writeFileSync(
    join(root, 'packages', 'cli', 'package.json'),
    JSON.stringify({ name: '@graphql-mesh/cli', version: '0.104.7' }),
  );
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-m', 'chore(release): update monorepo packages versions'], {
    cwd: root,
  });

  assert.deepEqual(changedPublicPackages(root), [
    { name: '@graphql-mesh/cli', version: '0.104.7' },
  ]);
});

test('collectReleasePackages stays empty when HEAD did not bump versions', async () => {
  const packages = await collectReleasePackages({
    cwd: process.cwd(),
    baseRef: 'HEAD',
    fetchImpl: async () => {
      throw new Error('registry should not be queried for an empty release');
    },
  });
  assert.deepEqual(packages, []);
});
