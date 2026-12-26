/**
 * Create and reconcile git tags for a Mesh release.
 *
 * The reusable publish workflow always runs `git push origin --tags` after
 * `changeset publish`. Git rejects that push when a local tag object differs
 * from a remote tag of the same name, even if both point at the same commit.
 * Keep remote tags that already point at this commit, and fail if a remote
 * tag for this release points somewhere else.
 */
import { execFileSync } from 'node:child_process';
import { packageKey } from './publish-log.mjs';

/**
 * @param {string} cwd
 * @param {string[]} args
 * @param {{ encoding?: BufferEncoding, stdio?: import('node:child_process').StdioOptions }} [options]
 */
export function git(cwd, args, options = {}) {
  return execFileSync('git', args, {
    cwd,
    encoding: options.encoding || 'utf8',
    stdio: options.stdio || ['ignore', 'pipe', 'pipe'],
    // The tag list of this repository is larger than the 1 MiB default.
    maxBuffer: 256 * 1024 * 1024,
  });
}

/**
 * @param {string} cwd
 */
export function headCommit(cwd) {
  return git(cwd, ['rev-parse', 'HEAD']).trim();
}

/**
 * @param {string} cwd
 * @param {string} tag
 */
export function localTagCommit(cwd, tag) {
  try {
    return git(cwd, ['rev-parse', '-q', '--verify', `refs/tags/${tag}^{commit}`]).trim();
  } catch {
    return null;
  }
}

/**
 * @param {string} output
 * @returns {Map<string, { object: string, commit: string }>}
 */
function parseRemoteTags(output) {
  /** @type {Map<string, { object: string, commit: string }>} */
  const tags = new Map();
  for (const line of String(output || '').split('\n')) {
    const match = line.trim().match(/^([0-9a-f]{40})\s+refs\/tags\/(.+?)(\^\{\})?$/);
    if (!match) continue;
    const [, sha, name, peeled] = match;
    // `git ls-remote` prints the peeled commit right after an annotated tag.
    tags.set(name, { object: peeled ? (tags.get(name)?.object ?? sha) : sha, commit: sha });
  }
  return tags;
}

/**
 * @param {string} output
 * @returns {Map<string, string>}
 */
export function parseRemoteTagCommits(output) {
  return new Map([...parseRemoteTags(output)].map(([name, tag]) => [name, tag.commit]));
}

/**
 * @param {string} cwd
 */
function listRemoteTags(cwd) {
  return parseRemoteTags(git(cwd, ['ls-remote', '--tags', 'origin']));
}

/**
 * @param {string} cwd
 * @returns {Map<string, string>}
 */
function listLocalTagObjects(cwd) {
  const output = git(cwd, [
    'for-each-ref',
    '--format=%(objectname) %(refname:strip=2)',
    'refs/tags',
  ]);
  return new Map(
    output
      .split('\n')
      .filter(Boolean)
      .map(line => {
        const separator = line.indexOf(' ');
        return [line.slice(separator + 1), line.slice(0, separator)];
      }),
  );
}

/**
 * @param {string} tag
 * @param {string} commit
 * @param {string} head
 */
function assertRemoteTagAtHead(tag, commit, head) {
  if (commit !== head) {
    throw new Error(`Remote tag ${tag} points at ${commit}, not the current commit ${head}`);
  }
}

/**
 * Create missing annotated tags. If the remote already has the tag at this
 * commit, leave the remote tag unchanged. If the remote tag points at a
 * different commit, fail.
 * @param {{ name: string, version: string }[]} packages
 * @param {string} cwd
 */
export function ensureGitTags(packages, cwd) {
  const remoteTags = listRemoteTags(cwd);
  const head = headCommit(cwd);
  for (const pkg of packages) {
    const tag = packageKey(pkg);
    const remoteTag = remoteTags.get(tag);
    if (remoteTag) {
      assertRemoteTagAtHead(tag, remoteTag.commit, head);
      continue;
    }
    const localCommit = localTagCommit(cwd, tag);
    if (localCommit === head) continue;
    if (localCommit) {
      throw new Error(`Local tag ${tag} does not point at the current commit ${head}`);
    }
    git(cwd, ['tag', tag, '-m', tag]);
  }
}

/**
 * Prepare local tags for `git push origin --tags`. Fail if the remote tag of a
 * package in this release does not point at HEAD. Then drop every local tag
 * whose object differs from the remote one: git would reject the push, and the
 * local copy can be stale because the remote tag moved after checkout.
 * @param {string} cwd
 * @param {{ packages: { name: string, version: string }[] }} options
 */
export function reconcileRemoteTags(cwd, { packages }) {
  const remoteTags = listRemoteTags(cwd);
  const head = headCommit(cwd);
  for (const pkg of packages) {
    const tag = packageKey(pkg);
    const remoteTag = remoteTags.get(tag);
    if (remoteTag) assertRemoteTagAtHead(tag, remoteTag.commit, head);
  }
  for (const [tag, object] of listLocalTagObjects(cwd)) {
    const remoteTag = remoteTags.get(tag);
    if (remoteTag && remoteTag.object !== object) git(cwd, ['tag', '-d', tag]);
  }
}
