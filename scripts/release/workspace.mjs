/**
 * Collect public workspace packages whose versions changed on this commit.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { unionPackages } from './publish-log.mjs';
import { assertPublishedFromCommit, waitForRegistryVersions } from './registry.mjs';
import { headCommit } from './tags.mjs';

/**
 * @param {string} root
 */
export function collectWorkspacePublicPackages(root) {
  const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const patterns = Array.isArray(rootPkg.workspaces)
    ? rootPkg.workspaces
    : rootPkg.workspaces?.packages;
  if (!Array.isArray(patterns)) {
    throw new Error('package.json#workspaces is missing or unsupported');
  }
  /** @type {{ name: string, version: string, dir: string, relDir: string }[]} */
  const packages = [];
  for (const pattern of patterns) {
    for (const dir of expandWorkspaceGlob(root, pattern)) {
      const pkgPath = join(dir, 'package.json');
      if (!existsSync(pkgPath)) continue;
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
      if (!pkg.name || pkg.private || !pkg.version) continue;
      packages.push({
        name: pkg.name,
        version: pkg.version,
        dir,
        relDir: relative(root, dir) || '.',
      });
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
 * @param {string} cwd
 * @param {string} ref
 * @param {string} relPath
 */
function readPackageJsonAtRef(cwd, ref, relPath) {
  try {
    const raw = execFileSync('git', ['show', `${ref}:${relPath.replaceAll('\\', '/')}`], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Public packages whose version changed on this commit.
 * @param {string} cwd
 * @param {string} [baseRef]
 */
export function changedPublicPackages(cwd, baseRef = 'HEAD^') {
  execFileSync('git', ['rev-parse', '--verify', `${baseRef}^{commit}`], {
    cwd,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const current = collectWorkspacePublicPackages(cwd);
  /** @type {{ name: string, version: string }[]} */
  const changed = [];
  for (const pkg of current) {
    const previous = readPackageJsonAtRef(cwd, baseRef, join(pkg.relDir, 'package.json'));
    if (!previous || previous.version !== pkg.version) {
      changed.push({ name: pkg.name, version: pkg.version });
    }
  }
  return unionPackages(changed);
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
  const changed = changedPublicPackages(cwd, baseRef);
  if (changed.length === 0) return [];
  await waitForRegistryVersions(changed, {
    fetchImpl: options.fetchImpl,
    ...options.waitOptions,
  });
  await assertPublishedFromCommit(changed, headCommit(cwd), options.fetchImpl);
  return changed;
}
