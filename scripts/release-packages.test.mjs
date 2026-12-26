import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  isStagedVersionConflict,
  packageKey,
  parseChangesetsPublishLog,
} from './release/publish-log.mjs';
import { recoverStagedPublish } from './release/recover.mjs';
import {
  assertPublishedFromCommit,
  registryVersionUrl,
  waitForRegistryVersions,
} from './release/registry.mjs';
import {
  ensureGitTags,
  headCommit,
  localTagCommit,
  parseRemoteTagCommits,
  reconcileRemoteTags,
} from './release/tags.mjs';
import { changedPublicPackages, collectReleasePackages } from './release/workspace.mjs';

const CHANGESETS3_SUCCESS = `
These packages will be published as they were not found in the registry:
@graphql-mesh/cli@0.104.7
@graphql-mesh/plugin-mock@0.109.4
69 packages are already published.
Successfully published:
@graphql-mesh/cli@0.104.7
@graphql-mesh/plugin-mock@0.109.4
Created git tags.
`;

const CHANGESETS3_E409 = `
These packages will be published as they were not found in the registry:
@graphql-mesh/plugin-mock@0.109.4
@graphql-mesh/cli@0.104.7
Publishing packages (8/35)...
Successfully published:
@graphql-mesh/cli@0.104.7
Some packages failed to publish:
@graphql-mesh/plugin-mock@0.109.4
└ E409: 409 Conflict - PUT https://registry.npmjs.org/@graphql-mesh%2fplugin-mock - Cannot publish over previously staged version "0.109.4".
`;

test('parseChangesetsPublishLog reads Changesets 3 Successfully published lines', () => {
  const parsed = parseChangesetsPublishLog(CHANGESETS3_SUCCESS);
  assert.deepEqual(parsed.published, [
    { name: '@graphql-mesh/cli', version: '0.104.7' },
    { name: '@graphql-mesh/plugin-mock', version: '0.109.4' },
  ]);
  assert.equal(parsed.failed.length, 0);
});

test('parseChangesetsPublishLog reads headings that follow progress output', () => {
  const parsed = parseChangesetsPublishLog(
    CHANGESETS3_SUCCESS.replace(
      'Successfully published:',
      '◒  Publishing packages (1/2)...◇  Successfully published:',
    ),
  );
  assert.equal(parsed.published.length, 2);
});

test('parseChangesetsPublishLog reads E409 staged-version failures', () => {
  const parsed = parseChangesetsPublishLog(CHANGESETS3_E409);
  assert.deepEqual(parsed.published, [{ name: '@graphql-mesh/cli', version: '0.104.7' }]);
  assert.equal(parsed.failed.length, 1);
  assert.equal(parsed.failed[0].name, '@graphql-mesh/plugin-mock');
  assert.equal(parsed.failed[0].code, 'E409');
  assert.equal(isStagedVersionConflict(parsed.failed[0]), true);
});

test('isStagedVersionConflict ignores other registry errors', () => {
  assert.equal(
    isStagedVersionConflict({
      code: 'E409',
      message: 'Cannot publish over previously published versions',
    }),
    false,
  );
  assert.equal(
    isStagedVersionConflict({
      code: 'E500',
      message: 'Cannot publish over previously staged version "1.0.0"',
    }),
    false,
  );
});

test('waitForRegistryVersions resolves after a staged version becomes readable', async () => {
  let calls = 0;
  const fetchImpl = async url => {
    calls += 1;
    if (calls === 1) return { ok: false, status: 404, json: async () => ({}) };
    return {
      ok: true,
      status: 200,
      json: async () => ({ version: '0.109.4', _id: '@graphql-mesh/plugin-mock@0.109.4' }),
    };
  };
  await waitForRegistryVersions([{ name: '@graphql-mesh/plugin-mock', version: '0.109.4' }], {
    fetchImpl,
    timeoutMs: 50,
    intervalMs: 1,
    sleep: async () => {},
  });
  assert.equal(calls, 2);
  assert.equal(
    registryVersionUrl('@graphql-mesh/plugin-mock', '0.109.4'),
    'https://registry.npmjs.org/%40graphql-mesh%2Fplugin-mock/0.109.4',
  );
});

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
const REJECTED_10320 = [
  '@graphql-mesh/plugin-mock@0.109.4',
  '@graphql-mesh/plugin-snapshot@0.108.4',
  '@graphql-mesh/transform-cache@0.109.4',
  '@graphql-mesh/transform-extend@0.108.3',
  '@graphql-mesh/transform-rate-limit@0.109.4',
  '@graphql-mesh/transform-replace-field@0.109.4',
  '@graphql-mesh/transform-resolvers-composition@0.108.3',
  '@graphql-mesh/transport-common@2.0.8',
  '@graphql-tools/delegate@14.0.8',
];
const UNTRIED_10320 = [
  '@graphql-tools/batch-delegate@11.0.9',
  '@graphql-mesh/compose-cli@2.0.2',
  '@graphql-tools/federation@6.0.18',
  '@graphql-mesh/fusion-composition@0.12.10',
  '@graphql-mesh/fusion-runtime@3.0.18',
  '@graphql-mesh/hive-external-composition@0.1.5',
  '@graphql-mesh/incontext-sdk-codegen@0.4.18',
  '@graphql-mesh/cli@0.104.7',
  '@graphql-mesh/config@0.112.5',
  '@graphql-mesh/graphql@0.108.4',
  '@graphql-mesh/supergraph@0.14.4',
  '@graphql-mesh/merger-bare@0.109.3',
  '@graphql-mesh/merger-stitching@0.109.3',
  '@graphql-mesh/runtime@0.110.4',
  '@graphql-mesh/transform-filter-schema@0.108.4',
  '@omnigraph/mongo@0.2.3',
  '@omnigraph/neo4j@0.15.3',
  '@omnigraph/protobuf@0.4.2',
  '@graphql-tools/stitch@12.0.17',
  '@graphql-tools/stitching-directives@5.0.9',
  '@graphql-mesh/subgraph@0.1.9',
  '@graphql-mesh/transport-http@2.0.9',
  '@graphql-mesh/transport-http-callback@2.0.8',
  '@graphql-mesh/transport-mongo@0.2.3',
  '@graphql-mesh/transport-ws@3.0.8',
  '@graphql-tools/wrap@12.0.9',
];

const SNAPSHOT_COMMIT_10320 = 'ed3c43a4823f93fec21f463027a1414d8450c23a';

/**
 * An npm registry where versions become readable some time after npm accepts
 * them, and a `changeset publish` that stops after the first failing chunk.
 * Versions come from `head` unless `manifests` says otherwise.
 */
function createFakeRelease({
  chunks,
  staged = [],
  readableAfterMs = 60_000,
  failWith = {},
  manifests = {},
  head = headCommit(process.cwd()),
}) {
  let clock = 0;
  const readableAt = new Map(staged.map(id => [id, readableAfterMs]));
  const readable = id => readableAt.has(id) && readableAt.get(id) <= clock;
  const puts = [];
  const published = [];
  const publish = async () => {
    const plan = chunks.map(chunk => chunk.filter(id => !readable(id))).filter(c => c.length > 0);
    if (plan.length === 0) return { exitCode: 0, output: 'No unpublished projects to publish.\n' };
    const lines = [
      'These packages will be published as they were not found in the registry:',
      ...plan.flat(),
      '69 packages are already published.',
    ];
    const succeeded = [];
    const failed = [];
    for (const chunk of plan) {
      for (const id of chunk) {
        puts.push(id);
        const version = id.slice(id.lastIndexOf('@') + 1);
        if (failWith[id]) {
          failed.push(id, `└ ${failWith[id]}`);
        } else if (readableAt.has(id)) {
          failed.push(
            id,
            `└ E409: 409 Conflict - PUT https://registry.npmjs.org/x - Cannot publish over previously staged version "${version}".`,
          );
        } else {
          readableAt.set(id, clock + readableAfterMs);
          succeeded.push(id);
        }
      }
      if (failed.length > 0) break;
    }
    published.push(...succeeded);
    if (succeeded.length > 0) lines.push('◇  Successfully published:', ...succeeded);
    if (failed.length > 0) lines.push('Some packages failed to publish:', ...failed);
    return { exitCode: failed.length > 0 ? 1 : 0, output: lines.join('\n') };
  };
  return {
    publish,
    // Another publisher uploads the version.
    stage: (id, afterMs = 2 * readableAfterMs) => readableAt.set(id, clock + afterMs),
    puts,
    published,
    fetchImpl: async url => {
      const [name, version] = new URL(url).pathname.slice(1).split('/').map(decodeURIComponent);
      if (!readable(`${name}@${version}`)) return { ok: false, status: 404 };
      const manifest = { version, gitHead: head, ...manifests[`${name}@${version}`] };
      return { ok: true, status: 200, json: async () => manifest };
    },
    waitOptions: {
      now: () => clock,
      sleep: async ms => {
        clock += ms;
      },
    },
  };
}

function toPackage(id) {
  const separator = id.lastIndexOf('@');
  return { name: id.slice(0, separator), version: id.slice(separator + 1) };
}

function writeWorkspace(root, ids, version) {
  for (const id of ids) {
    const pkg = toPackage(id);
    const dir = join(root, 'packages', pkg.name.replace('/', '-'));
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: pkg.name, version: version || pkg.version }),
    );
  }
}

function createReleaseRepo10320() {
  const all = [...REJECTED_10320, ...UNTRIED_10320];
  const origin = mkdtempSync(join(tmpdir(), 'mesh-release-origin-'));
  writeFileSync(
    join(origin, 'package.json'),
    JSON.stringify({ name: 'root', private: true, workspaces: ['packages/*'] }),
  );
  writeWorkspace(origin, all, '0.0.0');
  initRepo(origin);
  const cwd = cloneRepo(origin);
  writeWorkspace(cwd, all);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-m', 'chore(release): update monorepo packages versions');
  return { all, cwd, head: headCommit(cwd) };
}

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

test('assertPublishedFromCommit reads provenance when the manifest has no gitHead', async () => {
  const commit = 'bcd40f84820295d6b56754405cb8b5abd98aa659';
  const statement = {
    predicate: { buildDefinition: { resolvedDependencies: [{ digest: { gitCommit: commit } }] } },
  };
  const attestations = [
    { predicateType: 'https://github.com/npm/attestation/tree/main/specs/publish/v0.1' },
    {
      predicateType: 'https://slsa.dev/provenance/v1',
      bundle: {
        dsseEnvelope: { payload: Buffer.from(JSON.stringify(statement)).toString('base64') },
      },
    },
  ];
  const fetchFrom = provenance => async url => {
    if (!url.includes('/attestations/')) {
      return { ok: true, status: 200, json: async () => ({ version: '1.0.0' }) };
    }
    assert.ok(url.endsWith('/attestations/%40scope%2Fpkg%401.0.0'));
    if (!provenance) return { ok: false, status: 404 };
    return { ok: true, status: 200, json: async () => ({ attestations }) };
  };
  const packages = [{ name: '@scope/pkg', version: '1.0.0' }];
  await assertPublishedFromCommit(packages, commit, fetchFrom(true));
  await assert.rejects(
    assertPublishedFromCommit(packages, 'other', fetchFrom(true)),
    /published from commit bcd40f84/,
  );
  await assert.rejects(
    assertPublishedFromCommit(packages, commit, fetchFrom(false)),
    /does not say which commit/,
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

function initRepo(root) {
  execFileSync('git', ['init'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'mesh@example.com'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'Mesh'], { cwd: root });
  writeFileSync(join(root, 'README.md'), 'mesh\n');
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: root });
}

test('parseRemoteTagCommits peels annotated tags to the commit', () => {
  const commits = parseRemoteTagCommits(
    [
      '1d8d743402801d07d0fe98812aebb7c558d0e5c5 refs/tags/@graphql-mesh/cli@0.104.7',
      '4ddffacfc5bd0cc57549ac2a482faf54c437b9dc refs/tags/@graphql-mesh/cli@0.104.7^{}',
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa refs/tags/lightweight',
      '',
    ].join('\n'),
  );
  assert.equal(
    commits.get('@graphql-mesh/cli@0.104.7'),
    '4ddffacfc5bd0cc57549ac2a482faf54c437b9dc',
  );
  assert.equal(commits.get('lightweight'), 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
});

const CLI = { name: '@graphql-mesh/cli', version: '0.104.7' };
const CLI_TAG = '@graphql-mesh/cli@0.104.7';

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function commitFile(cwd, content) {
  writeFileSync(join(cwd, 'README.md'), content);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-m', content);
}

function cloneRepo(origin) {
  const local = join(mkdtempSync(join(tmpdir(), 'mesh-release-local-')), 'repo');
  execFileSync('git', ['clone', origin, local], { stdio: 'ignore' });
  git(local, 'config', 'user.email', 'mesh@example.com');
  git(local, 'config', 'user.name', 'Mesh');
  return local;
}

test('reconcileRemoteTags lets git push --tags succeed when the remote tag is the same commit', () => {
  const origin = mkdtempSync(join(tmpdir(), 'mesh-release-origin-'));
  initRepo(origin);
  const local = cloneRepo(origin);
  git(origin, 'tag', CLI_TAG, '-m', 'remote');
  git(local, 'tag', CLI_TAG, '-m', 'local');
  const remoteTag = git(origin, 'rev-parse', CLI_TAG);

  reconcileRemoteTags(local, { packages: [CLI] });
  assert.equal(localTagCommit(local, CLI_TAG), null);
  git(local, 'push', 'origin', '--tags');
  assert.equal(git(origin, 'rev-parse', CLI_TAG), remoteTag);
});

test('reconcileRemoteTags accepts a stale local tag when the remote tag moved to HEAD', () => {
  const origin = mkdtempSync(join(tmpdir(), 'mesh-release-origin-'));
  initRepo(origin);
  git(origin, 'tag', CLI_TAG, '-m', 'before amend');
  commitFile(origin, 'amended release');
  const local = cloneRepo(origin);
  git(origin, 'tag', '-f', CLI_TAG, '-m', 'after amend');
  const head = git(local, 'rev-parse', 'HEAD');
  assert.notEqual(localTagCommit(local, CLI_TAG), head);
  assert.throws(() => git(local, 'push', 'origin', '--tags'), /already exists/);

  reconcileRemoteTags(local, { packages: [CLI] });
  git(local, 'push', 'origin', '--tags');
  assert.equal(localTagCommit(origin, CLI_TAG), head);
});

test('reconcileRemoteTags fails instead of moving a release tag on another commit', () => {
  const origin = mkdtempSync(join(tmpdir(), 'mesh-release-origin-'));
  initRepo(origin);
  git(origin, 'tag', CLI_TAG, '-m', 'remote');
  const remoteTag = git(origin, 'rev-parse', CLI_TAG);
  // The local copy matches the remote tag, so only the comparison with HEAD can fail.
  const local = cloneRepo(origin);
  commitFile(local, 'next');

  assert.throws(() => reconcileRemoteTags(local, { packages: [CLI] }), /not the current commit/);
  assert.equal(git(origin, 'rev-parse', CLI_TAG), remoteTag);
});

test('reconcileRemoteTags ignores where tags of older versions point', () => {
  const origin = mkdtempSync(join(tmpdir(), 'mesh-release-origin-'));
  initRepo(origin);
  const same = '@graphql-mesh/cli@0.104.5';
  const moved = '@graphql-mesh/cli@0.104.6';
  git(origin, 'tag', same, '-m', same);
  git(origin, 'tag', moved, '-m', moved);
  commitFile(origin, 'second');
  const local = cloneRepo(origin);
  git(origin, 'tag', '-f', moved, '-m', 'moved');
  const remoteTags = git(origin, 'show-ref', '--tags');
  commitFile(local, 'release');
  git(local, 'tag', CLI_TAG, '-m', CLI_TAG);

  reconcileRemoteTags(local, { packages: [CLI] });
  git(local, 'push', 'origin', '--tags');
  assert.equal(localTagCommit(origin, CLI_TAG), git(local, 'rev-parse', 'HEAD'));
  git(origin, 'tag', '-d', CLI_TAG);
  assert.equal(git(origin, 'show-ref', '--tags'), remoteTags);
});

test('tag helpers read a remote tag list larger than the default exec buffer', () => {
  const origin = mkdtempSync(join(tmpdir(), 'mesh-release-origin-'));
  initRepo(origin);
  const local = cloneRepo(origin);
  const head = git(origin, 'rev-parse', 'HEAD');
  const refs = Array.from(
    { length: 12_000 },
    (_, i) =>
      `create refs/tags/@graphql-mesh/a-long-package-name-for-the-tag-list@0.0.${i} ${head}\n`,
  );
  execFileSync('git', ['update-ref', '--stdin'], { cwd: origin, input: refs.join('') });
  git(origin, 'pack-refs', '--all');

  ensureGitTags([CLI], local);
  reconcileRemoteTags(local, { packages: [CLI] });
  assert.equal(localTagCommit(local, CLI_TAG), head);
});

test('ensureGitTags leaves a remote tag that already points at HEAD', () => {
  const origin = mkdtempSync(join(tmpdir(), 'mesh-release-origin-'));
  const local = mkdtempSync(join(tmpdir(), 'mesh-release-local-'));
  initRepo(origin);
  execFileSync('git', ['tag', '@graphql-mesh/cli@0.104.7', '-m', 'remote'], { cwd: origin });
  execFileSync('git', ['clone', origin, local]);
  const before = execFileSync('git', ['rev-parse', 'refs/tags/@graphql-mesh/cli@0.104.7'], {
    cwd: origin,
    encoding: 'utf8',
  }).trim();

  ensureGitTags([{ name: '@graphql-mesh/cli', version: '0.104.7' }], local);
  const after = execFileSync('git', ['rev-parse', 'refs/tags/@graphql-mesh/cli@0.104.7'], {
    cwd: origin,
    encoding: 'utf8',
  }).trim();
  assert.equal(after, before);
});
