import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { changedPublicPackages, collectReleasePackages } from '../workspace.mjs';
import {
  createFakeRelease,
  createReleaseRepo10320,
  SNAPSHOT_COMMIT_10320,
} from './fake-release.mjs';
import { commitAll, git, initRepo, makeTempDir, writeJson } from './fixtures.mjs';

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

/** Repository whose last commit replaced `before` with `after`, as path to manifest. */
function createCommit(t, before, after) {
  const cwd = makeTempDir(t);
  const write = manifests => {
    rmSync(join(cwd, 'packages'), { recursive: true, force: true });
    for (const [dir, manifest] of Object.entries(manifests)) {
      writeJson(join(cwd, 'packages', dir, 'package.json'), manifest);
    }
  };
  writeJson(join(cwd, 'package.json'), {
    private: true,
    workspaces: ['packages/*', 'packages/legacy/*'],
  });
  write(before);
  initRepo(cwd);
  write(after);
  commitAll(cwd, 'change');
  return cwd;
}

const CLI = { name: '@graphql-mesh/cli', version: '0.104.6' };
const CONFIG = { name: '@graphql-mesh/config', version: '0.112.5' };

test('changedPublicPackages returns only versions bumped on HEAD', t => {
  const bumped = { ...CLI, version: '0.104.7' };
  const cwd = createCommit(t, { cli: CLI, config: CONFIG }, { cli: bumped, config: CONFIG });
  assert.deepEqual(changedPublicPackages(cwd), [bumped]);
});

test('changedPublicPackages ignores a package that only moved', t => {
  const cwd = createCommit(t, { cli: CLI }, { 'legacy/cli': CLI });
  assert.deepEqual(changedPublicPackages(cwd), []);
});

test('changedPublicPackages includes a moved package with a new version', t => {
  const bumped = { ...CLI, version: '0.104.7' };
  const cwd = createCommit(t, { cli: CLI }, { 'legacy/cli': bumped });
  assert.deepEqual(changedPublicPackages(cwd), [bumped]);
});

test('changedPublicPackages includes new, renamed and newly public packages', t => {
  const renamed = { ...CLI, name: '@graphql-mesh/command' };
  const added = { name: '@graphql-mesh/new', version: '0.0.0' };
  const cwd = createCommit(
    t,
    { cli: CLI, config: { ...CONFIG, private: true } },
    { cli: renamed, config: CONFIG, new: added },
  );
  assert.deepEqual(changedPublicPackages(cwd), [renamed, CONFIG, added]);
});

test('collectReleasePackages is empty while changesets are pending, because nothing was published', async t => {
  const cwd = createCommit(t, {}, { cli: CLI });
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ...CLI, gitHead: git(cwd, 'rev-parse', 'HEAD') }),
  });
  const options = { cwd, baseRef: 'HEAD^', fetchImpl };
  writeJson(join(cwd, '.changeset/pre.json'), { mode: 'pre', changesets: ['released'] });
  writeFileSync(join(cwd, '.changeset/README.md'), '');
  writeFileSync(join(cwd, '.changeset/released.md'), '');
  assert.deepEqual(await collectReleasePackages(options), [CLI]);

  writeFileSync(join(cwd, '.changeset/pending.md'), '');
  assert.deepEqual(await collectReleasePackages(options), []);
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
