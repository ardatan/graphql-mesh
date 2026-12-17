import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { changelogBody, collectChangelogs, listChangelogPackages } from './collect-changelogs.mjs';

test('changelogBody strips package H1 and demotes release H1s outside fences', () => {
  const input = [
    '# @graphql-mesh/compose-cli',
    '',
    '# 1.2.0',
    '',
    '- feat: something',
    '',
    '```md',
    '# keep this heading',
    '```',
    '',
    '## 1.1.0',
    '',
    '- fix: else',
  ].join('\n');

  const out = changelogBody(input);
  assert.doesNotMatch(out, /^# @graphql-mesh\/compose-cli/m);
  assert.match(out, /^## 1\.2\.0$/m);
  assert.match(out, /```md\n# keep this heading\n```/);
  assert.match(out, /^## 1\.1\.0$/m);
});

test('listChangelogPackages returns one entry per published package', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-changelogs-'));
  const packagesDir = path.join(root, 'packages');
  fs.mkdirSync(path.join(packagesDir, 'compose-cli'), { recursive: true });
  fs.mkdirSync(path.join(packagesDir, 'plugins', 'jwt'), { recursive: true });
  fs.mkdirSync(path.join(packagesDir, 'private-pkg'), { recursive: true });

  fs.writeFileSync(
    path.join(packagesDir, 'compose-cli', 'package.json'),
    JSON.stringify({ name: '@graphql-mesh/compose-cli' }),
  );
  fs.writeFileSync(
    path.join(packagesDir, 'compose-cli', 'CHANGELOG.md'),
    '# @graphql-mesh/compose-cli\n\n# 1.0.0\n\n- init\n',
  );
  fs.writeFileSync(
    path.join(packagesDir, 'plugins', 'jwt', 'package.json'),
    JSON.stringify({ name: '@graphql-mesh/plugin-jwt' }),
  );
  fs.writeFileSync(
    path.join(packagesDir, 'plugins', 'jwt', 'CHANGELOG.md'),
    '# @graphql-mesh/plugin-jwt\n\n## 0.1.0\n\n- init\n',
  );
  fs.writeFileSync(
    path.join(packagesDir, 'private-pkg', 'package.json'),
    JSON.stringify({ name: 'private-pkg', private: true }),
  );
  fs.writeFileSync(path.join(packagesDir, 'private-pkg', 'CHANGELOG.md'), '# private\n');

  const entries = listChangelogPackages(packagesDir);
  assert.equal(entries.length, 2);
  assert.deepEqual(
    entries.map(e => e.slug),
    ['compose-cli', 'plugins/jwt'],
  );
  const { count, slugs } = collectChangelogs(packagesDir);
  assert.equal(count, 2);
  assert.deepEqual(slugs, ['compose-cli', 'plugins/jwt']);
});
