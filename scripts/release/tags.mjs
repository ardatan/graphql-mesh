/**
 * Create and reconcile git tags for a Mesh release.
 *
 * The reusable publish workflow always runs `git push origin --tags` after
 * `changeset publish`. Git rejects that push when a local tag object differs
 * from a remote tag of the same name, even if both point at the same commit.
 * Keep remote tags that already point at this commit, and fail if a remote
 * tag points somewhere else.
 */
import { execFileSync } from 'node:child_process';
import { packageKey } from './publish-log.mjs';

/**
 * @param {string} cwd
 * @param {string[]} args
 * @param {{ encoding?: BufferEncoding, stdio?: import('node:child_process').StdioOptions }} [options]
 */
function git(cwd, args, options = {}) {
  return execFileSync('git', args, {
    cwd,
    encoding: options.encoding || 'utf8',
    stdio: options.stdio || ['ignore', 'pipe', 'pipe'],
  });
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
 * @returns {Map<string, string>}
 */
export function parseRemoteTagCommits(output) {
  /** @type {Map<string, string>} */
  const commits = new Map();
  /** @type {Map<string, string>} */
  const objects = new Map();
  for (const line of String(output || '').split('\n')) {
    const match = line.trim().match(/^([0-9a-f]{40})\s+refs\/tags\/(.+)$/);
    if (!match) continue;
    const sha = match[1];
    const name = match[2];
    if (name.endsWith('^{}')) {
      commits.set(name.slice(0, -3), sha);
    } else {
      objects.set(name, sha);
    }
  }
  for (const [name, sha] of objects) {
    if (!commits.has(name)) commits.set(name, sha);
  }
  return commits;
}

/**
 * @param {string} cwd
 * @param {string} [remote]
 */
export function listRemoteTagCommits(cwd, remote = 'origin') {
  const output = git(cwd, ['ls-remote', '--tags', remote]);
  return parseRemoteTagCommits(output);
}

/**
 * @param {string} cwd
 */
export function listLocalTags(cwd) {
  return git(cwd, ['tag', '-l'])
    .split('\n')
    .map(tag => tag.trim())
    .filter(Boolean);
}

/**
 * Create missing annotated tags. If the remote already has the tag at this
 * commit, leave the remote tag unchanged. If the remote tag points at a
 * different commit, fail.
 * @param {{ name: string, version: string }[]} packages
 * @param {string} cwd
 * @param {{ remoteCommits?: Map<string, string>, head?: string }} [options]
 */
export function ensureGitTags(packages, cwd, options = {}) {
  const remoteCommits = options.remoteCommits || listRemoteTagCommits(cwd);
  const head = options.head || git(cwd, ['rev-parse', 'HEAD']).trim();
  for (const pkg of packages) {
    const tag = packageKey(pkg);
    const remoteCommit = remoteCommits.get(tag);
    if (remoteCommit) {
      if (remoteCommit !== head) {
        throw new Error(
          `Remote tag ${tag} points at ${remoteCommit}, not the current commit ${head}`,
        );
      }
      continue;
    }
    if (localTagCommit(cwd, tag) === head) continue;
    if (localTagCommit(cwd, tag)) {
      throw new Error(`Local tag ${tag} does not point at the current commit ${head}`);
    }
    execFileSync('git', ['tag', tag, '-m', tag], { cwd, stdio: 'inherit' });
  }
}

/**
 * Drop local tags that already exist on the remote at the same commit so
 * `git push origin --tags` does not try to replace the remote tag object.
 * Fail if a local tag would move a remote tag to a different commit.
 * @param {string} cwd
 * @param {{ remote?: string, remoteCommits?: Map<string, string> }} [options]
 */
export function reconcileRemoteTags(cwd, options = {}) {
  const remote = options.remote || 'origin';
  const remoteCommits = options.remoteCommits || listRemoteTagCommits(cwd, remote);
  for (const tag of listLocalTags(cwd)) {
    const remoteCommit = remoteCommits.get(tag);
    if (!remoteCommit) continue;
    const localCommit = localTagCommit(cwd, tag);
    if (!localCommit) continue;
    if (localCommit !== remoteCommit) {
      throw new Error(
        `Remote tag ${tag} points at ${remoteCommit}, local tag points at ${localCommit}`,
      );
    }
    execFileSync('git', ['tag', '-d', tag], { cwd, stdio: 'ignore' });
  }
}
