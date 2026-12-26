import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const changesetBin = require.resolve('@changesets/cli/bin.js');
const SNAPSHOT = '-alpha-20261226002948-ed3c43a4823f93fec21f463027a1414d8450c23a';

const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const writeJson = (path, value) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2));
};

/** Steps of `build:snapshot` that run after the build itself. */
function snapshotSteps() {
  const { scripts } = readJson(join(repoRoot, 'package.json'));
  const [build, ...steps] = scripts['build:snapshot'].split(' && ');
  assert.equal(build, 'yarn build');
  return steps.map(step => (scripts[step.replace('yarn ', '')] || step).replace('node ', ''));
}

function createWorkspace(t, packages) {
  const root = mkdtempSync(join(tmpdir(), 'mesh-snapshot-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(join(repoRoot, 'scripts'), join(root, 'scripts'), { recursive: true });
  writeJson(join(root, 'package.json'), {
    name: 'fixture',
    private: true,
    packageManager: 'yarn@4.18.0',
    workspaces: { packages: ['packages/*'] },
  });
  writeFileSync(join(root, 'yarn.lock'), '');
  writeJson(join(root, '.changeset/config.json'), { access: 'public', baseBranch: 'master' });
  for (const [name, pkg] of Object.entries(packages)) {
    const manifest = { name: `@fixture/${name}`, ...pkg };
    writeJson(join(root, 'packages', name, 'package.json'), {
      ...manifest,
      publishConfig: { directory: 'dist', access: 'public' },
    });
    writeJson(join(root, 'packages', name, 'dist/package.json'), manifest);
  }
  return root;
}

/** Registry that has no versions yet and records every upload. */
async function startRegistry(t) {
  const uploads = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.setHeader('content-type', 'application/json');
    if (req.method === 'PUT') {
      uploads.push(...Object.values(JSON.parse(body).versions));
      res.end('{}');
      return;
    }
    res.statusCode = 404;
    res.end('{"error":"not_found"}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { uploads, url: `http://127.0.0.1:${server.address().port}/` };
}

test('alpha job skips the release branch and prepares manifests with build:snapshot', () => {
  const workflow = readFileSync(join(repoRoot, '.github/workflows/release.yml'), 'utf8');
  const alphaJob = workflow.slice(workflow.indexOf('\n  alpha:'), workflow.indexOf('\n  stable:'));
  assert.match(alphaJob, /github\.head_ref != 'changeset-release\/master'/);
  assert.match(alphaJob, /buildScript: build:snapshot\n/);
});

/** Same parsing as `extractPublishedPackages` in the-guild-org/changesets-snapshot-action. */
function packagesInSnapshotComment(stdout) {
  return stdout
    .split('\n')
    .map(line => line.match(/New tag:\s+(@[^/]+\/[^@]+|[^/]+)@([^\s]+)/))
    .filter(Boolean)
    .map(([, name, version]) => `${name}@${version}`)
    .sort();
}

/** Run the snapshot job commands that follow `changeset version --snapshot`. */
async function publishSnapshot(t, packages) {
  const root = createWorkspace(t, packages);
  const registry = await startRegistry(t);
  for (const script of snapshotSteps()) {
    await execFileAsync(process.execPath, [script], { cwd: root });
  }
  const userconfig = join(root, '.npmrc');
  writeFileSync(userconfig, `//${new URL(registry.url).host}/:_authToken=test\n`);
  const { stdout } = await execFileAsync(
    process.execPath,
    [changesetBin, 'publish', '--no-git-tag', '--tag', 'alpha'],
    {
      cwd: root,
      env: {
        ...process.env,
        npm_config_registry: registry.url,
        npm_config_userconfig: userconfig,
        npm_config_provenance: 'false',
        YARN_NPM_REGISTRY_SERVER: registry.url,
        YARN_UNSAFE_HTTP_WHITELIST: '127.0.0.1',
      },
    },
  );
  return {
    uploaded: Object.fromEntries(registry.uploads.map(pkg => [pkg.name, pkg])),
    commented: packagesInSnapshotComment(stdout),
  };
}

test('snapshot publish uploads only snapshots, without workspace ranges', async t => {
  const { uploaded, commented } = await publishSnapshot(t, {
    delegate: { version: '14.0.8' },
    stitch: {
      version: `12.0.18${SNAPSHOT}`,
      dependencies: { '@fixture/delegate': 'workspace:*', '@fixture/wrap': 'workspace:*' },
    },
    wrap: {
      version: `12.0.10${SNAPSHOT}`,
      dependencies: { '@fixture/delegate': 'workspace:*' },
    },
  });
  assert.deepEqual(Object.keys(uploaded).sort(), ['@fixture/stitch', '@fixture/wrap']);
  assert.deepEqual(uploaded['@fixture/wrap'].dependencies, { '@fixture/delegate': '^14.0.8' });
  assert.deepEqual(uploaded['@fixture/stitch'].dependencies, {
    '@fixture/delegate': '^14.0.8',
    '@fixture/wrap': `^12.0.10${SNAPSHOT}`,
  });
  assert.deepEqual(commented, [
    `@fixture/stitch@12.0.18${SNAPSHOT}`,
    `@fixture/wrap@12.0.10${SNAPSHOT}`,
  ]);
});

test('snapshot publish uploads nothing for a release commit without snapshots', async t => {
  const { uploaded, commented } = await publishSnapshot(t, {
    delegate: { version: '14.0.8' },
    wrap: { version: '12.0.9', dependencies: { '@fixture/delegate': 'workspace:*' } },
  });
  assert.deepEqual(uploaded, {});
  assert.deepEqual(commented, []);
});
