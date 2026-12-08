#!/usr/bin/env node
/**
 * Rewrite Yarn `workspace:` dependency ranges to concrete semver ranges in
 * publish manifests (`dist/package.json` when present).
 *
 * bob copies dependency ranges into dist/package.json as-is, and
 * `changeset publish` invokes `npm publish` (not `yarn npm publish`), so Yarn
 * never rewrites workspace: before the tarball is uploaded.
 */
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function loadJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function workspaceGlobs(rootPkg) {
  const workspaces = rootPkg.workspaces;
  if (Array.isArray(workspaces)) return workspaces;
  if (workspaces && Array.isArray(workspaces.packages)) return workspaces.packages;
  throw new Error('package.json#workspaces is missing or unsupported');
}

function expandGlob(pattern) {
  // Support the simple `foo/*` and `foo/bar/*` patterns used in this repo.
  const parts = pattern.split('/');
  const absParts = [root];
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

function collectWorkspacePackages() {
  const patterns = workspaceGlobs(loadJson(join(root, 'package.json')));
  const byName = new Map();
  for (const pattern of patterns) {
    for (const dir of expandGlob(pattern)) {
      const pkgPath = join(dir, 'package.json');
      if (!existsSync(pkgPath)) continue;
      const pkg = loadJson(pkgPath);
      if (!pkg.name || pkg.private) continue;
      byName.set(pkg.name, { version: pkg.version, pkgPath, pkg, dir });
    }
  }
  return byName;
}

function rewriteRange(range, version) {
  if (typeof range !== 'string' || !range.startsWith('workspace:')) {
    return { changed: false, value: range };
  }
  const rest = range.slice('workspace:'.length);
  if (rest === '*' || rest === '' || rest === '^') {
    return { changed: true, value: `^${version}` };
  }
  if (rest === '~') {
    return { changed: true, value: `~${version}` };
  }
  // workspace:1.2.3 or workspace:^1.2.3 — strip the protocol only
  return { changed: true, value: rest };
}

function rewriteDeps(deps, versions, pkgName, field) {
  if (!deps) return 0;
  let count = 0;
  for (const [depName, range] of Object.entries(deps)) {
    if (typeof range !== 'string' || !range.startsWith('workspace:')) continue;
    const target = versions.get(depName);
    if (!target?.version) {
      throw new Error(
        `${pkgName} ${field} depends on ${depName}@${range}, but that workspace package was not found`,
      );
    }
    const { changed, value } = rewriteRange(range, target.version);
    if (changed) {
      deps[depName] = value;
      count += 1;
    }
  }
  return count;
}

const versions = collectWorkspacePackages();
let filesTouched = 0;
let rangesRewritten = 0;

for (const [name, { pkgPath, pkg, dir }] of versions) {
  const directory = pkg.publishConfig?.directory;
  if (!directory) continue;
  const targetPath = join(dir, directory, 'package.json');
  if (!existsSync(targetPath)) continue;

  const manifest = loadJson(targetPath);
  let local = 0;
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    local += rewriteDeps(manifest[field], versions, name, field);
  }
  if (local > 0) {
    writeFileSync(targetPath, `${JSON.stringify(manifest, null, 2)}\n`);
    filesTouched += 1;
    rangesRewritten += local;
    console.log(`rewrote ${local} workspace range(s) in ${targetPath.replace(root + '/', '')}`);
  }
}

console.log(
  `rewrite-workspace-protocol: ${rangesRewritten} range(s) across ${filesTouched} manifest(s)`,
);
