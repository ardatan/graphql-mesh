import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  assemblePackageChangelog,
  collectChangelogs,
  listChangelogPackages,
  normalizeReleaseMarkdown,
  parsePackageTag,
  releasesByPackageName,
  splitAggregateReleaseBody,
} from './collect-changelogs.mjs';

test('parsePackageTag handles scoped package tags', () => {
  assert.deepEqual(parsePackageTag('@graphql-mesh/compose-cli@2.0.0'), {
    name: '@graphql-mesh/compose-cli',
    version: '2.0.0',
  });
  assert.equal(parsePackageTag('release-123'), null);
});

test('splitAggregateReleaseBody splits package sections and unescapes brackets', () => {
  const body = [
    '## @graphql-mesh/foo@1.0.1',
    '',
    '### Patch Changes',
    '',
    '- Updated dependencies',
    '  \\[[`abc`](https://github.com/ardatan/graphql-mesh/commit/abc)]:',
    '  - @graphql-mesh/bar@1.0.0',
    '',
    '## @graphql-mesh/bar@1.0.0',
    '',
    '### Minor Changes',
    '',
    '#### Hello',
    '',
    '[#1](https://github.com/ardatan/graphql-mesh/pull/1) · Thanks [@ardatan](https://github.com/ardatan)',
  ].join('\n');

  const sections = splitAggregateReleaseBody(body);
  assert.equal(sections.length, 2);
  assert.equal(sections[0].name, '@graphql-mesh/foo');
  assert.equal(sections[0].version, '1.0.1');
  assert.match(sections[0].content, /\[`abc`\]/);
  assert.doesNotMatch(sections[0].content, /\\\[/);
  assert.equal(sections[1].name, '@graphql-mesh/bar');
});

test('releasesByPackageName merges aggregate and per-package Releases', () => {
  const map = releasesByPackageName([
    {
      tag_name: 'release-1',
      published_at: '2026-01-02T00:00:00Z',
      html_url: 'https://github.com/ardatan/graphql-mesh/releases/tag/release-1',
      body: '## @graphql-mesh/foo@1.0.1\n\n### Patch Changes\n\npatch note\n',
    },
    {
      tag_name: '@graphql-mesh/foo@1.0.0',
      published_at: '2026-01-01T00:00:00Z',
      html_url:
        'https://github.com/ardatan/graphql-mesh/releases/tag/%40graphql-mesh%2Ffoo%401.0.0',
      body: '### Minor Changes\n\n#### First\n',
    },
  ]);
  const foo = map.get('@graphql-mesh/foo');
  assert.ok(foo);
  assert.deepEqual(
    foo.map(v => v.version),
    ['1.0.1', '1.0.0'],
  );
  const md = assemblePackageChangelog(foo);
  assert.match(md, /^## 1\.0\.1$/m);
  assert.match(md, /^## 1\.0\.0$/m);
});

test('normalizeReleaseMarkdown tidies dependency list spacing', () => {
  assert.equal(normalizeReleaseMarkdown('-   Updated dependencies'), '- Updated dependencies');
});

test('collectChangelogs writes pages from a Releases fixture', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-changelogs-'));
  const packagesDir = path.join(root, 'packages');
  fs.mkdirSync(path.join(packagesDir, 'compose-cli'), { recursive: true });
  fs.writeFileSync(
    path.join(packagesDir, 'compose-cli', 'package.json'),
    JSON.stringify({ name: '@graphql-mesh/compose-cli' }),
  );

  const fixture = path.join(root, 'releases.json');
  fs.writeFileSync(
    fixture,
    JSON.stringify([
      {
        tag_name: '@graphql-mesh/compose-cli@1.0.0',
        published_at: '2026-01-01T00:00:00Z',
        html_url: 'https://example.test/r',
        body: '### Minor Changes\n\n#### Init\n\nThanks [@ardatan](https://github.com/ardatan)\n',
      },
    ]),
  );

  const prev = process.env.MESH_CHANGELOG_RELEASES_FIXTURE;
  process.env.MESH_CHANGELOG_RELEASES_FIXTURE = fixture;
  // collectChangelogs writes under website/src/generated — use packagesRoot only;
  // point fixture via env. Re-import path: function uses websiteRoot for output.
  // For isolation, only assert list + releases helpers here; full write tested via env+packages.
  try {
    const entries = listChangelogPackages(packagesDir);
    assert.equal(entries.length, 1);
    const map = releasesByPackageName(JSON.parse(fs.readFileSync(fixture, 'utf8')));
    assert.equal(map.get('@graphql-mesh/compose-cli')?.length, 1);
    // End-to-end collect against real website generated dir with fixture
    const result = await collectChangelogs(packagesDir);
    assert.ok(result.count >= 1);
    const compose = result.entries.find(e => e.name === '@graphql-mesh/compose-cli');
    assert.ok(compose);
    assert.equal(compose.releaseCount, 1);
    assert.match(fs.readFileSync(path.join(process.cwd(), compose.bodyPath), 'utf8'), /#### Init/);
  } finally {
    if (prev === undefined) delete process.env.MESH_CHANGELOG_RELEASES_FIXTURE;
    else process.env.MESH_CHANGELOG_RELEASES_FIXTURE = prev;
  }
});
