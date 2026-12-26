/**
 * Runs the commands of the stable release job with the real Changesets, Yarn
 * and npm, against a local registry and a local git remote.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { promisify } from 'node:util';
import { startRegistry } from './fake-registry.mjs';
import {
  commitAll,
  createWorkspace,
  git,
  makeTempDir,
  repoRoot,
  setIdentity,
  stepsAfterBuild,
  writePackages,
} from './fixtures.mjs';

const execFileAsync = promisify(execFile);
const SNAPSHOT_COMMIT = 'ed3c43a4823f93fec21f463027a1414d8450c23a';
const DELEGATE = '@fixture/delegate@14.0.8';
const WRAP = '@fixture/wrap@12.0.9';
const STITCH = '@fixture/stitch@12.0.17';
const ALL = [DELEGATE, STITCH, WRAP];

const packagesAt = (delegate, wrap, stitch) => ({
  delegate: { version: delegate },
  wrap: { version: wrap, dependencies: { '@fixture/delegate': 'workspace:*' } },
  stitch: {
    version: stitch,
    dependencies: { '@fixture/delegate': 'workspace:*', '@fixture/wrap': 'workspace:*' },
  },
});

/** Checkout of a release commit that bumped all three packages. */
async function createRelease(t) {
  const registry = await startRegistry(t);
  const cwd = createWorkspace(t, packagesAt('14.0.7', '12.0.8', '12.0.16'));
  symlinkSync(join(repoRoot, 'node_modules'), join(cwd, 'node_modules'));
  writeFileSync(join(cwd, '.gitignore'), 'node_modules\ndist\n');
  const remote = makeTempDir(t);
  git(remote, 'init', '--bare');
  git(cwd, 'init', '--initial-branch=master');
  setIdentity(cwd);
  git(cwd, 'remote', 'add', 'origin', remote);
  commitAll(cwd, 'previous release');
  writePackages(cwd, packagesAt('14.0.8', '12.0.9', '12.0.17'));
  commitAll(cwd, 'chore(release): update monorepo packages versions');
  const head = git(cwd, 'rev-parse', 'HEAD');
  const { env } = registry;
  const node = (...args) => execFileAsync(process.execPath, args, { cwd, env });

  return {
    registry,
    cwd,
    remote,
    head,
    /** `yarn release` after the build, then the tag push of changesets-action. */
    async runStableJob() {
      let stdout = '';
      for (const step of stepsAfterBuild('release')) stdout += (await node(step)).stdout;
      git(cwd, 'push', 'origin', '--tags');
      return stdout;
    },
    async runResolveJob() {
      const output = join(cwd, 'github-output');
      writeFileSync(output, '');
      await execFileAsync(process.execPath, ['scripts/resolve-release-packages.mjs'], {
        cwd,
        env: { ...env, GITHUB_OUTPUT: output },
      });
      return Object.fromEntries(
        readFileSync(output, 'utf8')
          .trim()
          .split('\n')
          .map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
      );
    },
  };
}

const idsOf = uploads => uploads.map(upload => upload.id).sort();

function assertTaggedAtHead({ remote, head }) {
  assert.deepEqual(git(remote, 'tag', '-l').split('\n').sort(), ALL);
  for (const tag of ALL) assert.equal(git(remote, 'rev-parse', `${tag}^{commit}`), head, tag);
}

async function assertResolvesAll(release) {
  const { published, publishedPackages } = await release.runResolveJob();
  assert.equal(published, 'true');
  const ids = JSON.parse(publishedPackages).map(pkg => `${pkg.name}@${pkg.version}`);
  assert.deepEqual(ids.sort(), ALL);
}

test('release.yml runs the commands these tests cover', () => {
  const workflow = readFileSync(join(repoRoot, '.github/workflows/release.yml'), 'utf8');
  assert.match(workflow, /releaseScript: release\n/);
  assert.match(workflow, /run: node scripts\/resolve-release-packages\.mjs\n/);
});

test('release.yml recovers pending aggregate Releases when package resolution fails', () => {
  const workflow = readFileSync(join(repoRoot, '.github/workflows/release.yml'), 'utf8');
  const [, job] = workflow.split('\n  github-aggregate-release:\n');
  const condition = job.slice(job.indexOf('    if:'), job.indexOf('    runs-on:'));
  assert.match(condition, /!cancelled\(\)/);
  assert.match(condition, /needs\.stable\.result == 'success'/);
  assert.match(condition, /github\.ref == 'refs\/heads\/master'/);
});

describe('stable release', { concurrency: 3 }, () => {
  test('publishes, tags and reports every bumped package', async t => {
    const release = await createRelease(t);
    const stdout = await release.runStableJob();

    // The Changesets patch prints these lines only for snapshots.
    assert.ok(!stdout.includes('New tag:'));
    const { uploads } = release.registry;
    assert.deepEqual(idsOf(uploads), ALL);
    for (const { id, tags, manifest } of uploads) {
      assert.deepEqual(tags, ['latest'], id);
      assert.equal(manifest.gitHead, release.head, id);
    }
    const stitch = uploads.find(upload => upload.id === STITCH).manifest;
    assert.deepEqual(stitch.dependencies, {
      '@fixture/delegate': '^14.0.8',
      '@fixture/wrap': '^12.0.9',
    });
    assert.ok(!JSON.stringify(uploads).includes('workspace:'));
    assertTaggedAtHead(release);
    await assertResolvesAll(release);
  });

  test('recovers when the same commit already uploaded a version', async t => {
    const release = await createRelease(t);
    release.registry.stage({
      name: '@fixture/delegate',
      version: '14.0.8',
      gitHead: release.head,
    });
    await release.runStableJob();

    assert.deepEqual(release.registry.rejected, [DELEGATE]);
    assert.deepEqual(idsOf(release.registry.uploads), [STITCH, WRAP]);
    assertTaggedAtHead(release);
    await assertResolvesAll(release);
  });

  test('tags versions an earlier attempt of the same commit published', async t => {
    const release = await createRelease(t);
    release.registry.add({ name: '@fixture/delegate', version: '14.0.8', gitHead: release.head });
    await release.runStableJob();

    assert.deepEqual(release.registry.rejected, []);
    assert.deepEqual(idsOf(release.registry.uploads), [STITCH, WRAP]);
    assertTaggedAtHead(release);
  });

  test('publishes nothing when npm already serves a version from another commit', async t => {
    const release = await createRelease(t);
    release.registry.add({
      name: '@fixture/delegate',
      version: '14.0.8',
      gitHead: SNAPSHOT_COMMIT,
    });

    await assert.rejects(release.runStableJob(), error => {
      const reason = `${DELEGATE}: published from commit ${SNAPSHOT_COMMIT}`;
      assert.ok(error.stderr.includes(reason), error.stderr);
      return true;
    });
    assert.deepEqual(release.registry.uploads, []);
    assert.equal(git(release.remote, 'tag', '-l'), '');
  });

  const unusable = {
    'another commit uploaded a version': {
      manifest: { gitHead: SNAPSHOT_COMMIT },
      reason: `published from commit ${SNAPSHOT_COMMIT}`,
    },
    'an uploaded version has workspace ranges': {
      manifest: { dependencies: { '@fixture/batch-execute': 'workspace:*' } },
      reason: 'dependencies has @fixture/batch-execute@workspace:*',
    },
  };
  for (const [name, { manifest, reason }] of Object.entries(unusable)) {
    test(`fails without tags when ${name}`, async t => {
      const release = await createRelease(t);
      release.registry.stage({
        name: '@fixture/delegate',
        version: '14.0.8',
        gitHead: release.head,
        ...manifest,
      });

      await assert.rejects(release.runStableJob(), error => {
        assert.ok(error.stderr.includes(`${DELEGATE}: ${reason}`), error.stderr);
        return true;
      });
      assert.deepEqual(release.registry.rejected, [DELEGATE]);
      assert.deepEqual(release.registry.uploads, []);
      assert.equal(git(release.cwd, 'tag', '-l'), '');
      assert.equal(git(release.remote, 'tag', '-l'), '');
    });
  }
});
