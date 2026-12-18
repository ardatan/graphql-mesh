import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  collectChangelogs,
  datedReleasesForSite,
  isDatedReleaseTag,
  normalizeReleaseMarkdown,
  packageCountFromReleaseBody,
  parsePackageTag,
  splitAggregateReleaseBody,
} from './collect-changelogs.mjs';

test('isDatedReleaseTag accepts release-<ms> only', () => {
  assert.equal(isDatedReleaseTag('release-1797508800000'), true);
  assert.equal(isDatedReleaseTag('release-1'), true);
  assert.equal(isDatedReleaseTag('@graphql-mesh/compose-cli@2.0.0'), false);
  assert.equal(isDatedReleaseTag('release-abc'), false);
});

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

test('datedReleasesForSite keeps only release-* and skips per-package + drafts', () => {
  const rows = datedReleasesForSite([
    {
      tag_name: 'release-200',
      name: 'January 2, 2026',
      published_at: '2026-01-02T12:00:00Z',
      html_url: 'https://github.com/ardatan/graphql-mesh/releases/tag/release-200',
      body: '## @graphql-mesh/foo@1.0.1\n\n### Patch Changes\n\npatch note\n',
      draft: false,
    },
    {
      tag_name: 'release-100',
      name: 'January 1, 2026',
      published_at: '2026-01-01T12:00:00Z',
      html_url: 'https://github.com/ardatan/graphql-mesh/releases/tag/release-100',
      body: '## @graphql-mesh/foo@1.0.0\n\n### Minor Changes\n\n#### First\n',
      draft: false,
    },
    {
      tag_name: '@graphql-mesh/foo@9.9.9',
      name: '@graphql-mesh/foo@9.9.9',
      published_at: '2026-06-01T00:00:00Z',
      html_url: 'https://example.test/per-pkg',
      body: '### Major Changes\n\n#### Should be ignored\n',
      draft: false,
    },
    {
      tag_name: 'release-999',
      name: 'Draft day',
      published_at: '2026-06-02T00:00:00Z',
      html_url: 'https://example.test/draft',
      body: '## @graphql-mesh/foo@9.9.9\n\n### Major Changes\n\n#### Draft\n',
      draft: true,
    },
  ]);

  assert.deepEqual(
    rows.map(r => r.slug),
    ['release-200', 'release-100'],
  );
  assert.equal(rows[0].title, 'January 2, 2026');
  assert.equal(rows[0].packageCount, 1);
  assert.match(rows[0].body, /@graphql-mesh\/foo@1\.0\.1/);
});

test('normalizeReleaseMarkdown tidies dependency list spacing', () => {
  assert.equal(normalizeReleaseMarkdown('-   Updated dependencies'), '- Updated dependencies');
});

test('packageCountFromReleaseBody prefers mesh-aggregate marker over retained headings', () => {
  const body = [
    '<!-- mesh-aggregate:@graphql-mesh/foo@1.0.0,@graphql-mesh/bar@2.0.0,@graphql-mesh/baz@3.0.0 -->',
    '',
    '## @graphql-mesh/foo@1.0.0',
    '',
    'kept',
    '',
    '---',
    '',
    '_Release notes truncated to fit GitHub’s 125000-character limit. See package CHANGELOG.md files for the full text._',
  ].join('\n');
  const counts = packageCountFromReleaseBody(body);
  assert.equal(counts.packageCount, 3);
  assert.equal(counts.packageCountClipped, true);
});

test('collectChangelogs writes dated fixture output into a temporary directory', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-changelogs-'));
  const outDir = path.join(root, 'generated');
  const manifestPath = path.join(root, 'manifest.json');

  const fixture = path.join(root, 'releases.json');
  fs.writeFileSync(
    fixture,
    JSON.stringify([
      {
        tag_name: 'release-1000',
        name: 'January 1, 2026',
        published_at: '2026-01-01T00:00:00Z',
        html_url: 'https://example.test/r',
        draft: false,
        body: '## @graphql-mesh/compose-cli@1.0.0\n\n### Minor Changes\n\n#### Init\n\nThanks [@ardatan](https://github.com/ardatan)\n',
      },
      {
        tag_name: '@graphql-mesh/compose-cli@1.0.0',
        name: '@graphql-mesh/compose-cli@1.0.0',
        published_at: '2026-01-01T00:00:00Z',
        html_url: 'https://example.test/pkg',
        draft: false,
        body: '### Minor Changes\n\n#### Per-package should not appear\n',
      },
      {
        tag_name: 'release-2000',
        name: 'Draft only',
        published_at: '2026-06-01T00:00:00Z',
        html_url: 'https://example.test/draft',
        draft: true,
        body: '## @graphql-mesh/compose-cli@9.9.9\n\n### Major Changes\n\n#### Draft only\n',
      },
    ]),
  );

  const prev = process.env.MESH_CHANGELOG_RELEASES_FIXTURE;
  process.env.MESH_CHANGELOG_RELEASES_FIXTURE = fixture;
  try {
    const result = await collectChangelogs(undefined, {
      generatedDir: outDir,
      manifestPath,
      bodyPathBase: root,
    });
    assert.equal(result.count, 1);
    const entry = result.entries[0];
    assert.equal(entry.slug, 'release-1000');
    assert.equal(entry.title, 'January 1, 2026');
    assert.equal(entry.packageCount, 1);
    const body = fs.readFileSync(path.join(root, entry.bodyPath), 'utf8');
    assert.match(body, /#### Init/);
    assert.doesNotMatch(body, /Per-package should not appear/);
    assert.doesNotMatch(body, /Draft only/);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.source, 'github-releases-dated');
    assert.equal(manifest.datedReleaseCount, 1);
  } finally {
    if (prev === undefined) delete process.env.MESH_CHANGELOG_RELEASES_FIXTURE;
    else process.env.MESH_CHANGELOG_RELEASES_FIXTURE = prev;
  }
});
