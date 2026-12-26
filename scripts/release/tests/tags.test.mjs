import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  ensureGitTags,
  localTagCommit,
  parseRemoteTagCommits,
  reconcileRemoteTags,
} from '../tags.mjs';
import { cloneRepo, commitFile, git, initRepo } from './fixtures.mjs';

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
