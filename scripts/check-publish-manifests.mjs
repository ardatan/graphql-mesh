#!/usr/bin/env node
/**
 * Guard against publishing Yarn `workspace:` dependency ranges.
 *
 * For every public workspace package with publishConfig.directory, this script
 * runs `npm pack` from that directory (the same manifest path changeset
 * publish / npm publish uses) and fails if any dependency, peerDependency, or
 * optionalDependency range still starts with `workspace:`.
 *
 * Prefer this over `yarn pack`, which rewrites workspace: during packing and
 * would hide the bug that `npm publish` still has.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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

function collectPublishDirs() {
  const only = new Set(
    (process.env.MESH_CHECK_ONLY || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean),
  );
  const allowMissing = process.env.MESH_CHECK_EXISTING_ONLY === '1';
  const patterns = workspaceGlobs(loadJson(join(root, 'package.json')));
  const dirs = [];
  for (const pattern of patterns) {
    for (const dir of expandGlob(pattern)) {
      const pkgPath = join(dir, 'package.json');
      if (!existsSync(pkgPath)) continue;
      const pkg = loadJson(pkgPath);
      if (!pkg.name || pkg.private) continue;
      if (only.size && !only.has(pkg.name)) continue;
      const directory = pkg.publishConfig?.directory;
      if (!directory) continue;
      const publishDir = join(dir, directory);
      const manifestPath = join(publishDir, 'package.json');
      if (!existsSync(manifestPath)) {
        if (allowMissing) continue;
        throw new Error(
          `Missing publish manifest for ${pkg.name}: ${manifestPath.replace(root + '/', '')}. Run yarn build first.`,
        );
      }
      dirs.push({ name: pkg.name, version: pkg.version, publishDir, manifestPath });
    }
  }
  if (only.size && dirs.length === 0) {
    throw new Error(`MESH_CHECK_ONLY matched no publishable packages: ${[...only].join(', ')}`);
  }
  return dirs;
}

function findWorkspaceLeaks(manifest) {
  const leaks = [];
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    const deps = manifest[field] || {};
    for (const [dep, range] of Object.entries(deps)) {
      if (typeof range === 'string' && range.startsWith('workspace:')) {
        leaks.push({ field, dep, range });
      }
    }
  }
  return leaks;
}

const packages = collectPublishDirs();
const failures = [];
let checked = 0;

for (const { name, version, publishDir, manifestPath } of packages) {
  const onDiskLeaks = findWorkspaceLeaks(loadJson(manifestPath));
  if (onDiskLeaks.length) {
    failures.push({
      name,
      version,
      source: manifestPath.replace(root + '/', ''),
      leaks: onDiskLeaks,
    });
    continue;
  }

  const tmp = mkdtempSync(join(tmpdir(), 'mesh-publish-check-'));
  try {
    const packOut = execFileSync('npm', ['pack', '--json', '--ignore-scripts'], {
      cwd: publishDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const packed = JSON.parse(packOut);
    const filename = packed[0]?.filename;
    if (!filename) {
      throw new Error(`npm pack returned no filename for ${name}`);
    }
    const tgzPath = join(publishDir, filename);
    execFileSync('tar', ['-xzf', tgzPath, '-C', tmp], { stdio: 'pipe' });
    rmSync(tgzPath, { force: true });

    const packedManifestPath = join(tmp, 'package', 'package.json');
    if (!existsSync(packedManifestPath)) {
      throw new Error(`packed tarball for ${name} is missing package/package.json`);
    }
    const packedLeaks = findWorkspaceLeaks(loadJson(packedManifestPath));
    if (packedLeaks.length) {
      failures.push({
        name,
        version,
        source: `npm pack (${filename})`,
        leaks: packedLeaks,
      });
    } else {
      checked += 1;
    }
  } catch (error) {
    if (!failures.some(f => f.name === name)) {
      const detail =
        typeof error?.stderr === 'string' && error.stderr.trim()
          ? error.stderr.trim()
          : String(error?.message || error);
      failures.push({
        name,
        version,
        source: 'npm pack',
        leaks: [{ field: 'error', dep: '-', range: detail }],
      });
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (failures.length) {
  console.error(
    'check-publish-manifests: FAILED — workspace: ranges found in publish manifests:\n',
  );
  for (const failure of failures) {
    console.error(`- ${failure.name}@${failure.version} (${failure.source})`);
    for (const leak of failure.leaks) {
      console.error(`    ${leak.field}: ${leak.dep} -> ${leak.range}`);
    }
  }
  console.error(
    `\nRefusing to publish. Run: yarn build && node scripts/rewrite-workspace-protocol.mjs`,
  );
  process.exit(1);
}

console.log(
  `check-publish-manifests: OK — checked ${checked} packed package(s), no workspace: ranges`,
);
