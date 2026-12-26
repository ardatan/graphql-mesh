/**
 * Temporary git repositories and workspaces for the release script tests.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../../..');

export const readJson = path => JSON.parse(readFileSync(path, 'utf8'));

export function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2));
}

/**
 * @param {import('node:test').TestContext} t
 */
export function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mesh-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

export function setIdentity(cwd) {
  git(cwd, 'config', 'user.email', 'mesh@example.com');
  git(cwd, 'config', 'user.name', 'Mesh');
}

export function commitAll(cwd, message) {
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-m', message);
}

export function commitFile(cwd, content) {
  writeFileSync(join(cwd, 'README.md'), content);
  commitAll(cwd, content);
}

export function initRepo(cwd) {
  git(cwd, 'init', '--initial-branch=master');
  setIdentity(cwd);
  commitFile(cwd, 'init');
}

export function cloneRepo(origin) {
  const local = join(mkdtempSync(join(tmpdir(), 'mesh-release-local-')), 'repo');
  git(origin, 'clone', origin, local);
  setIdentity(local);
  return local;
}

/**
 * Commands of a package.json script that run after `yarn build`, as arguments
 * for node.
 * @param {string} name
 */
export function stepsAfterBuild(name) {
  const { scripts } = readJson(join(repoRoot, 'package.json'));
  const [build, ...steps] = scripts[name].split(' && ');
  if (build !== 'yarn build') throw new Error(`"${name}" does not start with "yarn build"`);
  return steps.map(step => (scripts[step.replace('yarn ', '')] || step).replace('node ', ''));
}

/**
 * Built workspace with a copy of the release scripts. Each package publishes
 * `dist`, whose manifest keeps `workspace:` ranges as the real build does.
 * @param {import('node:test').TestContext} t
 * @param {Record<string, { version: string, dependencies?: Record<string, string> }>} packages
 */
export function createWorkspace(t, packages) {
  const root = makeTempDir(t);
  cpSync(join(repoRoot, 'scripts'), join(root, 'scripts'), { recursive: true });
  writeJson(join(root, 'package.json'), {
    name: 'fixture',
    private: true,
    packageManager: readJson(join(repoRoot, 'package.json')).packageManager,
    workspaces: { packages: ['packages/*'] },
  });
  writeFileSync(join(root, 'yarn.lock'), '');
  writeJson(join(root, '.changeset/config.json'), { access: 'public', baseBranch: 'master' });
  writePackages(root, packages);
  return root;
}

export function writePackages(root, packages) {
  for (const [name, pkg] of Object.entries(packages)) {
    const manifest = { name: `@fixture/${name}`, ...pkg };
    writeJson(join(root, 'packages', name, 'package.json'), {
      ...manifest,
      publishConfig: { directory: 'dist', access: 'public' },
    });
    writeJson(join(root, 'packages', name, 'dist/package.json'), manifest);
  }
}
