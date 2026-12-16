import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// pins graphql to the given version through the root resolutions so that the
// whole repo can be tested against another graphql version (like v16 in ci).
// Apollo Server 6 is ESM-only while @apollo/subgraph is CJS; graphql's dual
// CJS/ESM builds create separate type realms, so we always resolve through
// patches that force a single entry for both require() and import.
const GRAPHQL_PATCHES = {
  16: 'patch:graphql@npm%3A16.15.0#~/.yarn/patches/graphql-npm-16.15.0-e97f4a6fa2.patch',
  17: 'patch:graphql@npm%3A17.1.0#~/.yarn/patches/graphql-npm-17.1.0-db7d76a5a9.patch',
};

const version = process.argv[2];
if (!version) {
  throw new Error('Usage: node scripts/match-graphql.mjs <version>');
}

function resolveGraphqlResolution(requested) {
  const major = String(requested).match(/(\d+)/)?.[1];
  const patch = major && GRAPHQL_PATCHES[major];
  if (!patch) {
    throw new Error(
      `Unsupported graphql version "${requested}". Expected a range whose major is one of ${Object.keys(GRAPHQL_PATCHES).join(', ')}.`,
    );
  }
  return patch;
}

const packageJsonPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'package.json',
);
const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
const resolution = resolveGraphqlResolution(version);

if (packageJson.resolutions.graphql === resolution) {
  console.log(`graphql@${version} is already used (${resolution})`);
} else {
  packageJson.resolutions.graphql = resolution;
  writeFileSync(packageJsonPath, JSON.stringify(packageJson, null, 2) + '\n');
  console.log(`Using graphql@${version} via ${resolution}, run "yarn install" to apply`);
}
