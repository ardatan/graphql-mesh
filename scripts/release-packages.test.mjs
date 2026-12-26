import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { isStagedVersionConflict, parseChangesetsPublishLog } from './release/publish-log.mjs';
import { recoverStagedPublish } from './release/recover.mjs';
import { registryVersionUrl, waitForRegistryVersions } from './release/registry.mjs';
import {
  ensureGitTags,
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
      return { ok: true, status: 200, json: async () => ({ version }) };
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

test('reconcileRemoteTags lets git push --tags succeed when the remote tag is the same commit', () => {
  const origin = mkdtempSync(join(tmpdir(), 'mesh-release-origin-'));
  const local = join(mkdtempSync(join(tmpdir(), 'mesh-release-local-')), 'repo');
  initRepo(origin);
  execFileSync('git', ['clone', origin, local]);
  execFileSync('git', ['config', 'user.email', 'mesh@example.com'], { cwd: local });
  execFileSync('git', ['config', 'user.name', 'Mesh'], { cwd: local });
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: origin, encoding: 'utf8' }).trim();

  execFileSync('git', ['tag', '@graphql-mesh/cli@0.104.7', '-m', 'remote'], { cwd: origin });
  execFileSync('git', ['tag', '@graphql-mesh/cli@0.104.7', '-m', 'local'], { cwd: local });
  assert.equal(localTagCommit(local, '@graphql-mesh/cli@0.104.7'), head);

  reconcileRemoteTags(local);
  assert.equal(localTagCommit(local, '@graphql-mesh/cli@0.104.7'), null);
  execFileSync('git', ['push', 'origin', '--tags'], { cwd: local });
  const remoteHead = execFileSync(
    'git',
    ['rev-parse', 'refs/tags/@graphql-mesh/cli@0.104.7^{commit}'],
    { cwd: origin, encoding: 'utf8' },
  ).trim();
  assert.equal(remoteHead, head);
});

test('reconcileRemoteTags fails instead of moving a remote tag on another commit', () => {
  const origin = mkdtempSync(join(tmpdir(), 'mesh-release-origin-'));
  const local = join(mkdtempSync(join(tmpdir(), 'mesh-release-local-')), 'repo');
  initRepo(origin);
  execFileSync('git', ['clone', origin, local]);
  execFileSync('git', ['config', 'user.email', 'mesh@example.com'], { cwd: local });
  execFileSync('git', ['config', 'user.name', 'Mesh'], { cwd: local });

  execFileSync('git', ['tag', '@graphql-mesh/cli@0.104.7', '-m', 'remote'], { cwd: origin });
  writeFileSync(join(local, 'README.md'), 'next\n');
  execFileSync('git', ['add', '.'], { cwd: local });
  execFileSync('git', ['commit', '-m', 'next'], { cwd: local });
  execFileSync('git', ['tag', '@graphql-mesh/cli@0.104.7', '-m', 'local'], { cwd: local });

  assert.throws(() => reconcileRemoteTags(local), /points at/);
  const remoteHead = execFileSync(
    'git',
    ['rev-parse', 'refs/tags/@graphql-mesh/cli@0.104.7^{commit}'],
    { cwd: origin, encoding: 'utf8' },
  ).trim();
  const originHead = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: origin,
    encoding: 'utf8',
  }).trim();
  assert.equal(remoteHead, originHead);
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
