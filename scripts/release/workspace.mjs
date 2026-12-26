/**
 * Collect public workspace packages whose versions changed on this commit.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, matchesGlob } from 'node:path';
import { unionPackages } from './publish-log.mjs';
import { assertPublishedFromCommit, waitForRegistryVersions } from './registry.mjs';
import { git, headCommit } from './tags.mjs';

/**
 * @param {{ workspaces?: string[] | { packages?: string[] } }} rootPkg
 * @returns {string[]}
 */
function workspacePatterns({ workspaces }) {
  const patterns = Array.isArray(workspaces) ? workspaces : workspaces?.packages;
  if (!Array.isArray(patterns)) {
    throw new Error('package.json#workspaces is missing or unsupported');
  }
  return patterns;
}

/**
 * @param {string} root
 */
export function collectWorkspacePublicPackages(root) {
  const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  /** @type {{ name: string, version: string }[]} */
  const packages = [];
  for (const pattern of workspacePatterns(rootPkg)) {
    for (const dir of expandWorkspaceGlob(root, pattern)) {
      const pkgPath = join(dir, 'package.json');
      if (!existsSync(pkgPath)) continue;
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
      if (!pkg.name || pkg.private || !pkg.version) continue;
      packages.push({ name: pkg.name, version: pkg.version });
    }
  }
  return packages;
}

/**
 * @param {string} root
 * @param {string} pattern
 */
function expandWorkspaceGlob(root, pattern) {
  const parts = pattern.split('/');
  const matches = [];

  function walk(i, base) {
    if (i === parts.length) {
      matches.push(base);
      return;
    }
    const part = parts[i];
    if (part === '*') {
      if (!existsSync(base)) return;
      for (const entry of readdirSync(base)) {
        const next = join(base, entry);
        if (statSync(next).isDirectory()) walk(i + 1, next);
      }
      return;
    }
    walk(i + 1, join(base, part));
  }

  walk(0, root);
  return matches;
}

/**
 * Versions of the public workspace packages at a git ref, by package name.
 * @param {string} cwd
 * @param {string} ref
 * @returns {Map<string, string>}
 */
function publicVersionsAtRef(cwd, ref) {
  const readManifest = path => JSON.parse(git(cwd, ['show', `${ref}:${path}`]));
  const patterns = workspacePatterns(readManifest('package.json'));
  /** @type {Map<string, string>} */
  const versions = new Map();
  for (const path of git(cwd, ['ls-tree', '-r', '-z', '--name-only', ref]).split('\0')) {
    if (!path.endsWith('/package.json')) continue;
    if (!patterns.some(pattern => matchesGlob(dirname(path), pattern))) continue;
    const pkg = readManifest(path);
    if (pkg.name && pkg.version && !pkg.private) versions.set(pkg.name, pkg.version);
  }
  return versions;
}

/**
 * Public packages whose version changed on this commit, or that were not public
 * under this name before it. A package that only moved is not included.
 * @param {string} cwd
 * @param {string} [baseRef]
 */
export function changedPublicPackages(cwd, baseRef = 'HEAD^') {
  const previous = publicVersionsAtRef(cwd, baseRef);
  return unionPackages(
    collectWorkspacePublicPackages(cwd).filter(pkg => previous.get(pkg.name) !== pkg.version),
  );
}

/**
 * The stable job opens a release pull request instead of publishing while there
 * are changesets that no prerelease has used yet.
 * @param {string} cwd
 */
function hasPendingChangesets(cwd) {
  const dir = join(cwd, '.changeset');
  if (!existsSync(dir)) return false;
  const prePath = join(dir, 'pre.json');
  const pre = existsSync(prePath) ? JSON.parse(readFileSync(prePath, 'utf8')) : {};
  const used = new Set(pre.mode === 'pre' ? pre.changesets : []);
  return readdirSync(dir).some(
    file => file.endsWith('.md') && file !== 'README.md' && !used.has(file.slice(0, -3)),
  );
}

/**
 * Packages for this release: public workspace versions that changed on HEAD
 * and are readable on the registry. Fails if a version on the registry does not
 * come from this commit or cannot be installed.
 * @param {{
 *   cwd?: string,
 *   baseRef?: string,
 *   fetchImpl?: typeof fetch,
 *   waitOptions?: Parameters<typeof waitForRegistryVersions>[1],
 * }} [options]
 */
export async function collectReleasePackages(options = {}) {
  const cwd = options.cwd || process.cwd();
  const baseRef = options.baseRef || process.env.MESH_RELEASE_BASE_REF || 'HEAD^';
  if (hasPendingChangesets(cwd)) return [];
  const changed = changedPublicPackages(cwd, baseRef);
  if (changed.length === 0) return [];
  await waitForRegistryVersions(changed, {
    fetchImpl: options.fetchImpl,
    ...options.waitOptions,
  });
  await assertPublishedFromCommit(changed, headCommit(cwd), options.fetchImpl);
  return changed;
}
