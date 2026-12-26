#!/usr/bin/env node
/**
 * Keep a pull request snapshot from publishing stable versions.
 *
 * `changeset publish --tag alpha` uploads every public package whose version is
 * missing from the registry, not only the ones `changeset version --snapshot`
 * bumped. A branch that contains a release commit can therefore publish its
 * stable versions before the master release job does. Changesets ignores
 * private packages, so mark every package without a snapshot version private.
 * `privatePackages.version` keeps its config check from rejecting snapshot
 * packages that depend on a private one.
 *
 * This edits package.json files and .changeset/config.json in place and is
 * meant for the throwaway CI checkout of the snapshot job.
 */
import { existsSync, globSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// Matches `snapshot.prereleaseTemplate` in .changeset/config.json.
const SNAPSHOT_VERSION = /-[0-9A-Za-z]+-\d{14}-[0-9a-f]{7,40}$/;

const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

const { workspaces } = readJson(join(root, 'package.json'));

const snapshots = [];
const skipped = [];
for (const dir of new Set(globSync(workspaces.packages, { cwd: root }))) {
  const pkgPath = join(root, dir, 'package.json');
  if (!existsSync(pkgPath)) continue;
  const pkg = readJson(pkgPath);
  if (!pkg.name || pkg.private) continue;
  if (SNAPSHOT_VERSION.test(pkg.version)) {
    snapshots.push(pkg.name);
    continue;
  }
  writeJson(pkgPath, { ...pkg, private: true });
  skipped.push(pkg.name);
}

const configPath = join(root, '.changeset/config.json');
writeJson(configPath, {
  ...readJson(configPath),
  privatePackages: { version: true, tag: false },
});

console.log(
  `skip-unsnapshotted-packages: ${snapshots.length} snapshot package(s) to publish, ${skipped.length} skipped`,
);
