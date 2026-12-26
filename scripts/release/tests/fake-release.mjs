/**
 * Simulated Changesets publishes, with the package list of release #10320.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { headCommit } from '../tags.mjs';
import { cloneRepo, git, initRepo } from './fixtures.mjs';

export const CHANGESETS3_E409 = `
These packages will be published as they were not found in the registry:
@graphql-mesh/plugin-mock@0.109.4
@graphql-mesh/cli@0.104.7
Publishing packages (8/35)...
Successfully published:
@graphql-mesh/cli@0.104.7
Some packages failed to publish:
@graphql-mesh/plugin-mock@0.109.4
└ E409: 409 Conflict - PUT https://registry.npmjs.org/@graphql-mesh%2fplugin-mock - Cannot publish over previously staged version "0.109.4".
`;

export const REJECTED_10320 = [
  '@graphql-mesh/plugin-mock@0.109.4',
  '@graphql-mesh/plugin-snapshot@0.108.4',
  '@graphql-mesh/transform-cache@0.109.4',
  '@graphql-mesh/transform-extend@0.108.3',
  '@graphql-mesh/transform-rate-limit@0.109.4',
  '@graphql-mesh/transform-replace-field@0.109.4',
  '@graphql-mesh/transform-resolvers-composition@0.108.3',
  '@graphql-mesh/transport-common@2.0.8',
  '@graphql-tools/delegate@14.0.8',
];
export const UNTRIED_10320 = [
  '@graphql-tools/batch-delegate@11.0.9',
  '@graphql-mesh/compose-cli@2.0.2',
  '@graphql-tools/federation@6.0.18',
  '@graphql-mesh/fusion-composition@0.12.10',
  '@graphql-mesh/fusion-runtime@3.0.18',
  '@graphql-mesh/hive-external-composition@0.1.5',
  '@graphql-mesh/incontext-sdk-codegen@0.4.18',
  '@graphql-mesh/cli@0.104.7',
  '@graphql-mesh/config@0.112.5',
  '@graphql-mesh/graphql@0.108.4',
  '@graphql-mesh/supergraph@0.14.4',
  '@graphql-mesh/merger-bare@0.109.3',
  '@graphql-mesh/merger-stitching@0.109.3',
  '@graphql-mesh/runtime@0.110.4',
  '@graphql-mesh/transform-filter-schema@0.108.4',
  '@omnigraph/mongo@0.2.3',
  '@omnigraph/neo4j@0.15.3',
  '@omnigraph/protobuf@0.4.2',
  '@graphql-tools/stitch@12.0.17',
  '@graphql-tools/stitching-directives@5.0.9',
  '@graphql-mesh/subgraph@0.1.9',
  '@graphql-mesh/transport-http@2.0.9',
  '@graphql-mesh/transport-http-callback@2.0.8',
  '@graphql-mesh/transport-mongo@0.2.3',
  '@graphql-mesh/transport-ws@3.0.8',
  '@graphql-tools/wrap@12.0.9',
];

export const SNAPSHOT_COMMIT_10320 = 'ed3c43a4823f93fec21f463027a1414d8450c23a';

/**
 * An npm registry where versions become readable some time after npm accepts
 * them, and a `changeset publish` that stops after the first failing chunk.
 * Versions come from `head` unless `manifests` says otherwise.
 */
export function createFakeRelease({
  chunks,
  staged = [],
  readableAfterMs = 60_000,
  failWith = {},
  manifests = {},
  head = headCommit(process.cwd()),
}) {
  let clock = 0;
  const readableAt = new Map(staged.map(id => [id, readableAfterMs]));
  const readable = id => readableAt.has(id) && readableAt.get(id) <= clock;
  const puts = [];
  const published = [];
  const publish = async () => {
    const plan = chunks.map(chunk => chunk.filter(id => !readable(id))).filter(c => c.length > 0);
    if (plan.length === 0) return { exitCode: 0, output: 'No unpublished projects to publish.\n' };
    const lines = [
      'These packages will be published as they were not found in the registry:',
      ...plan.flat(),
      '69 packages are already published.',
    ];
    const succeeded = [];
    const failed = [];
    for (const chunk of plan) {
      for (const id of chunk) {
        puts.push(id);
        const version = id.slice(id.lastIndexOf('@') + 1);
        if (failWith[id]) {
          failed.push(id, `└ ${failWith[id]}`);
        } else if (readableAt.has(id)) {
          failed.push(
            id,
            `└ E409: 409 Conflict - PUT https://registry.npmjs.org/x - Cannot publish over previously staged version "${version}".`,
          );
        } else {
          readableAt.set(id, clock + readableAfterMs);
          succeeded.push(id);
        }
      }
      if (failed.length > 0) break;
    }
    published.push(...succeeded);
    if (succeeded.length > 0) lines.push('◇  Successfully published:', ...succeeded);
    if (failed.length > 0) lines.push('Some packages failed to publish:', ...failed);
    return { exitCode: failed.length > 0 ? 1 : 0, output: lines.join('\n') };
  };
  return {
    publish,
    // Another publisher uploads the version.
    stage: (id, afterMs = 2 * readableAfterMs) => readableAt.set(id, clock + afterMs),
    puts,
    published,
    fetchImpl: async url => {
      const [name, version] = new URL(url).pathname.slice(1).split('/').map(decodeURIComponent);
      if (!readable(`${name}@${version}`)) return { ok: false, status: 404 };
      const manifest = { version, gitHead: head, ...manifests[`${name}@${version}`] };
      return { ok: true, status: 200, json: async () => manifest };
    },
    waitOptions: {
      now: () => clock,
      sleep: async ms => {
        clock += ms;
      },
    },
  };
}

export function toPackage(id) {
  const separator = id.lastIndexOf('@');
  return { name: id.slice(0, separator), version: id.slice(separator + 1) };
}

function writeWorkspace(root, ids, version) {
  for (const id of ids) {
    const pkg = toPackage(id);
    const dir = join(root, 'packages', pkg.name.replace('/', '-'));
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: pkg.name, version: version || pkg.version }),
    );
  }
}

export function createReleaseRepo10320() {
  const all = [...REJECTED_10320, ...UNTRIED_10320];
  const origin = mkdtempSync(join(tmpdir(), 'mesh-release-origin-'));
  writeFileSync(
    join(origin, 'package.json'),
    JSON.stringify({ name: 'root', private: true, workspaces: ['packages/*'] }),
  );
  writeWorkspace(origin, all, '0.0.0');
  initRepo(origin);
  const cwd = cloneRepo(origin);
  writeWorkspace(cwd, all);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-m', 'chore(release): update monorepo packages versions');
  return { all, cwd, head: headCommit(cwd) };
}
