import assert from 'node:assert/strict';
import test from 'node:test';
import { packageKey } from '../publish-log.mjs';
import { recoverStagedPublish } from '../recover.mjs';
import { headCommit, localTagCommit } from '../tags.mjs';
import { collectReleasePackages } from '../workspace.mjs';
import {
  CHANGESETS3_E409,
  createFakeRelease,
  createReleaseRepo10320,
  REJECTED_10320,
  SNAPSHOT_COMMIT_10320,
  UNTRIED_10320,
} from './fake-release.mjs';
import { git } from './fixtures.mjs';

test('recoverStagedPublish tags attempted packages once E409 versions are readable', async () => {
  const tagged = [];
  const result = await recoverStagedPublish({
    output: CHANGESETS3_E409,
    exitCode: 1,
    cwd: process.cwd(),
    fetchImpl: async url => {
      const version = String(url).endsWith('/0.104.7') ? '0.104.7' : '0.109.4';
      const manifest = { version, gitHead: headCommit(process.cwd()) };
      return { ok: true, status: 200, json: async () => manifest };
    },
    waitOptions: { timeoutMs: 20, intervalMs: 1, sleep: async () => {} },
    tagPackages: packages => {
      tagged.push(...packages);
    },
  });
  assert.equal(result.recovered, true);
  assert.deepEqual(tagged, [
    { name: '@graphql-mesh/cli', version: '0.104.7' },
    { name: '@graphql-mesh/plugin-mock', version: '0.109.4' },
  ]);
});

test('recoverStagedPublish does not recover mixed publish failures', async () => {
  const result = await recoverStagedPublish({
    output: `
Some packages failed to publish:
@graphql-mesh/plugin-mock@0.109.4
└ E409: Cannot publish over previously staged version "0.109.4".
@graphql-mesh/cli@0.104.7
└ E500: internal error
`,
    exitCode: 1,
    cwd: process.cwd(),
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ version: '0.109.4' }) }),
    tagPackages: () => {
      throw new Error('should not tag');
    },
  });
  assert.equal(result.recovered, false);
});

// The first #10320 publish: 35 packages, and npm rejected all nine of the first
// dependency chunk, so Changesets never tried the other 26. A pull request
// snapshot job was publishing the same versions, some with `workspace:` ranges.

test('recoverStagedPublish rejects the #10320 versions a pull request snapshot published', async () => {
  const { all, cwd, head } = createReleaseRepo10320();
  const manifests = Object.fromEntries(all.map(id => [id, { gitHead: SNAPSHOT_COMMIT_10320 }]));
  manifests['@graphql-tools/delegate@14.0.8'].dependencies = {
    '@graphql-tools/batch-execute': 'workspace:*',
  };
  const release = createFakeRelease({
    chunks: [REJECTED_10320, UNTRIED_10320],
    staged: REJECTED_10320,
    manifests,
    head,
  });
  const first = await release.publish();
  let error;
  await recoverStagedPublish({ ...first, cwd, ...release }).catch(err => {
    error = err;
  });

  assert.ok(error);
  for (const id of REJECTED_10320) {
    assert.ok(error.message.includes(`${id}: published from commit ${SNAPSHOT_COMMIT_10320}`), id);
  }
  assert.match(error.message, /dependencies has @graphql-tools\/batch-execute@workspace:\*/);
  assert.deepEqual(release.published, []);
  assert.equal(git(cwd, 'tag', '-l'), '');
});

test('recoverStagedPublish rejects untried packages another publisher uploaded meanwhile', async () => {
  const release = createFakeRelease({
    chunks: [['staged@1.0.0'], ['foreign@1.0.0', 'own@1.0.0']],
    staged: ['staged@1.0.0'],
    manifests: { 'foreign@1.0.0': { gitHead: SNAPSHOT_COMMIT_10320 } },
  });
  const first = await release.publish();
  release.stage('foreign@1.0.0', 0);
  await assert.rejects(
    recoverStagedPublish({
      ...first,
      cwd: process.cwd(),
      ...release,
      tagPackages: () => {
        throw new Error('should not tag');
      },
    }),
    /1 version\(s\)[\s\S]*foreign@1\.0\.0: published from commit/,
  );
});

test('recoverStagedPublish publishes the packages a #10320-shaped attempt never tried', async () => {
  const { all, cwd, head } = createReleaseRepo10320();
  // Here an earlier attempt of the same release commit uploaded the first chunk.
  const release = createFakeRelease({
    chunks: [REJECTED_10320, UNTRIED_10320],
    staged: REJECTED_10320,
    head,
  });
  const first = await release.publish();
  assert.equal(first.exitCode, 1);
  const result = await recoverStagedPublish({ ...first, cwd, ...release });

  assert.equal(result.exitCode, 0);
  assert.equal(result.recovered, true);
  assert.deepEqual(release.published, UNTRIED_10320);
  assert.equal(new Set(release.puts).size, release.puts.length);
  for (const id of all) assert.equal(localTagCommit(cwd, id), head, id);

  const publishedPackages = await collectReleasePackages({ cwd, ...release });
  assert.deepEqual(publishedPackages.map(packageKey).sort(), [...all].sort());
});

test('recoverStagedPublish does not publish a version again after npm accepted it', async () => {
  const release = createFakeRelease({
    chunks: [['staged@1.0.0', 'accepted@1.0.0'], ['untried@1.0.0']],
    staged: ['staged@1.0.0'],
  });
  // `accepted` becomes readable a minute after `staged`.
  await release.waitOptions.sleep(59_000);
  const result = await recoverStagedPublish({
    ...(await release.publish()),
    cwd: process.cwd(),
    ...release,
    tagPackages: () => {},
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(release.puts, ['staged@1.0.0', 'accepted@1.0.0', 'untried@1.0.0']);
});

test('recoverStagedPublish recovers a conflict in a later chunk too', async () => {
  const release = createFakeRelease({
    chunks: [['first@1.0.0'], ['second@1.0.0'], ['third@1.0.0']],
    staged: ['first@1.0.0'],
  });
  const first = await release.publish();
  release.stage('second@1.0.0');
  const result = await recoverStagedPublish({
    ...first,
    cwd: process.cwd(),
    ...release,
    tagPackages: () => {},
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(release.published, ['third@1.0.0']);
});

test('recoverStagedPublish fails when a later publish hits another error', async () => {
  const release = createFakeRelease({
    chunks: [['staged@1.0.0'], ['broken@1.0.0']],
    staged: ['staged@1.0.0'],
    failWith: { 'broken@1.0.0': 'E403: Forbidden' },
  });
  const result = await recoverStagedPublish({
    ...(await release.publish()),
    cwd: process.cwd(),
    ...release,
    tagPackages: () => {
      throw new Error('should not tag');
    },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(result.recovered, false);
});

test('recoverStagedPublish stops when a readable version keeps conflicting', async () => {
  const conflict = {
    exitCode: 1,
    output: `These packages will be published as they were not found in the registry:
stuck@1.0.0
untried@1.0.0
Some packages failed to publish:
stuck@1.0.0
└ E409: Cannot publish over previously staged version "1.0.0".
`,
  };
  let reruns = 0;
  const result = await recoverStagedPublish({
    ...conflict,
    cwd: process.cwd(),
    publish: async () => {
      reruns += 1;
      return conflict;
    },
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ version: '1.0.0', gitHead: headCommit(process.cwd()) }),
    }),
    tagPackages: () => {
      throw new Error('should not tag');
    },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(reruns, 1);
});
