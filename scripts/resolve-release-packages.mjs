#!/usr/bin/env node
/**
 * Write the Mesh release package list for later workflow jobs.
 *
 * The reusable stable workflow still reports `publishedPackages` from
 * `New tag:` stdout. Changesets 3 does not print those lines, so this
 * script rebuilds the list from version changes on the release commit
 * and from versions that are readable on the npm registry. It fails when one of
 * those versions was not published from the release commit.
 */
import { appendFileSync } from 'node:fs';
import { collectReleasePackages } from './release/workspace.mjs';

async function main() {
  const packages = await collectReleasePackages();
  const published = packages.length > 0;
  const payload = JSON.stringify(packages);
  console.log(`Resolved ${packages.length} release package(s).`);
  if (packages.length > 0) {
    for (const pkg of packages) console.log(`${pkg.name}@${pkg.version}`);
  }

  const outputPath = process.env.GITHUB_OUTPUT;
  if (outputPath) {
    appendFileSync(outputPath, `published=${published}\n`);
    appendFileSync(outputPath, `publishedPackages=${payload}\n`);
  } else {
    console.log(payload);
  }
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
