#!/usr/bin/env node
/**
 * Post-publish verification: fetch npm manifests for the given name@version
 * list (or a default list file) and report any dependency ranges that start
 * with `workspace:`.
 *
 * Usage:
 *   node scripts/scan-npm-workspace-leaks.mjs
 *   node scripts/scan-npm-workspace-leaks.mjs @graphql-mesh/fusion-runtime@3.0.0 ...
 */
import { readFileSync } from 'node:fs';

const DEFAULT_PACKAGES = [
  '@graphql-mesh/fusion-composition@0.12.0',
  '@graphql-mesh/fusion-runtime@3.0.0',
  '@graphql-mesh/incontext-sdk-codegen@0.4.0',
  '@graphql-mesh/string-interpolation@0.6.0',
  '@graphql-mesh/subgraph@0.1.0',
  '@graphql-mesh/transport-common@2.0.1',
  '@graphql-mesh/transport-connect@0.13.0',
  '@graphql-mesh/transport-http@2.0.1',
  '@graphql-mesh/transport-http-callback@2.0.1',
  '@graphql-mesh/transport-ws@3.0.1',
  '@graphql-mesh/utils@0.108.0',
  '@graphql-tools/batch-delegate@11.0.1',
  '@graphql-tools/delegate@14.0.0',
  '@graphql-tools/executor-graphql-ws@4.0.1',
  '@graphql-tools/executor-http@4.0.1',
  '@graphql-tools/federation@6.0.0',
  '@graphql-tools/stitch@12.0.0',
  '@graphql-tools/stitching-directives@5.0.1',
  '@graphql-tools/wrap@12.0.1',
];

function parseNameVersion(spec) {
  const idx = spec.rfind ? spec.rfind('@') : spec.lastIndexOf('@');
  if (idx <= 0) throw new Error(`expected name@version, got ${spec}`);
  return { name: spec.slice(0, idx), version: spec.slice(idx + 1) };
}

async function fetchManifest(name, version) {
  const enc = name.replace('/', '%2F');
  const res = await fetch(`https://registry.npmjs.org/${enc}/${version}`);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${name}@${version}`);
  }
  return res.json();
}

function findLeaks(manifest) {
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

const specs = process.argv.slice(2);
const packages = specs.length ? specs : DEFAULT_PACKAGES;

const affected = [];
const clean = [];
const errors = [];

for (const spec of packages) {
  const { name, version } = parseNameVersion(spec);
  try {
    const manifest = await fetchManifest(name, version);
    const leaks = findLeaks(manifest);
    if (leaks.length) affected.push({ spec, leaks });
    else clean.push(spec);
  } catch (error) {
    errors.push({ spec, error: String(error.message || error) });
  }
}

console.log(JSON.stringify({ affected, clean, errors }, null, 2));
if (affected.length || errors.length) process.exit(1);
