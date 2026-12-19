import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  collectChangelogs,
  datedReleasesForSite,
  DEPENDENCY_ONLY_RELEASE_NOTE,
  filterReleaseMarkdownForSite,
  isDatedReleaseTag,
  normalizeReleaseMarkdown,
  packageCountFromReleaseBody,
  parsePackageTag,
  splitAggregateReleaseBody,
  stripUpdatedDependencies,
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
  assert.equal(rows[1].packageCount, 1);
  assert.match(rows[1].body, /#### First/);
});

test('normalizeReleaseMarkdown tidies dependency list spacing', () => {
  assert.equal(normalizeReleaseMarkdown('-   Updated dependencies'), '- Updated dependencies');
});

test('packageCountFromReleaseBody counts remaining sections after the website filter', () => {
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
  assert.equal(counts.packageCount, 1);
  assert.equal(counts.packageCountClipped, true);
});

const historicalDependencyOnly = [
  '## @graphql-mesh/fusion-runtime@3.0.12',
  '',
  '### Patch Changes',
  '',
  '- Updated dependencies',
  '  [[`8b85768`](https://github.com/ardatan/graphql-mesh/commit/8b85768)]:',
  '  - @graphql-tools/stitch@12.0.11',
  '  - @graphql-tools/federation@6.0.12',
].join('\n');

test('stripUpdatedDependencies drops historical and future dependency lists', () => {
  const historical = [
    '### Patch Changes',
    '',
    '- Updated dependencies []:',
    '  - @graphql-mesh/fusion-runtime@3.0.12',
    '',
    '- [#10230](https://github.com/ardatan/graphql-mesh/pull/10230) Thanks - real note',
  ].join('\n');
  const strippedHistorical = stripUpdatedDependencies(historical);
  assert.match(strippedHistorical, /real note/);
  assert.doesNotMatch(strippedHistorical, /Updated dependencies/);
  assert.doesNotMatch(strippedHistorical, /fusion-runtime@3\.0\.12/);

  const future = [
    '### Patch Changes',
    '',
    '#### Real change',
    '',
    'Keep this note.',
    '',
    '#### Updated dependencies',
    '',
    '[`abc`](https://github.com/ardatan/graphql-mesh/commit/abc)',
    '',
    '- `@graphql-mesh/bar@1.0.0`',
  ].join('\n');
  const strippedFuture = stripUpdatedDependencies(future);
  assert.match(strippedFuture, /Keep this note/);
  assert.doesNotMatch(strippedFuture, /Updated dependencies/);
  assert.doesNotMatch(strippedFuture, /@graphql-mesh\/bar@1\.0\.0/);
});

test('filterReleaseMarkdownForSite omits dependency-only sections and keeps real notes', () => {
  const body = [
    '## @graphql-mesh/cache-inmemory-lru@0.12.2',
    '',
    '### Patch Changes',
    '',
    '- Long TTLs are chained.',
    '',
    historicalDependencyOnly,
    '',
    '## @graphql-mesh/incontext-sdk-codegen@0.4.12',
    '',
    '### Patch Changes',
    '',
    '- Updated dependencies []:',
    '  - @graphql-mesh/fusion-runtime@3.0.12',
    '',
    '## @graphql-mesh/plugin-rate-limit@0.111.0',
    '',
    '### Minor Changes',
    '',
    '- identifyFn support.',
    '',
    '### Patch Changes',
    '',
    '- dependencies updates:',
    '  - Added dependency `parse-duration@^2.1.11` (to `dependencies`)',
    '  - Removed dependency `@envelop/rate-limiter@^11.0.2` (from `dependencies`)',
    '',
    '- Updated dependencies',
    '  [[`fe43940`](https://github.com/ardatan/graphql-mesh/commit/fe43940)]:',
    '  - @graphql-mesh/utils@0.108.5',
    '',
    '## @graphql-tools/federation@6.0.12',
    '',
    '### Patch Changes',
    '',
    '#### Updated dependencies',
    '',
    '- `@graphql-tools/stitch@12.0.11`',
  ].join('\n');

  const filtered = filterReleaseMarkdownForSite(body);
  assert.match(filtered, /cache-inmemory-lru@0\.12\.2/);
  assert.match(filtered, /Long TTLs are chained/);
  assert.match(filtered, /plugin-rate-limit@0\.111\.0/);
  assert.match(filtered, /identifyFn support/);
  assert.match(filtered, /Added dependency `parse-duration@\^2\.1\.11`/);
  assert.match(filtered, /Removed dependency `@envelop\/rate-limiter@\^11\.0\.2`/);
  assert.doesNotMatch(filtered, /fusion-runtime@3\.0\.12/);
  assert.doesNotMatch(filtered, /incontext-sdk-codegen@0\.4\.12/);
  assert.doesNotMatch(filtered, /federation@6\.0\.12/);
  assert.doesNotMatch(filtered, /Updated dependencies/);
  assert.equal(packageCountFromReleaseBody(body).packageCount, 2);
});

test('filterReleaseMarkdownForSite shows a fallback when every section is dependency-only', () => {
  const body = [
    historicalDependencyOnly,
    '',
    '## @graphql-mesh/incontext-sdk-codegen@0.4.12',
    '',
    '### Patch Changes',
    '',
    '- Updated dependencies []:',
    '  - @graphql-mesh/fusion-runtime@3.0.12',
  ].join('\n');
  assert.equal(filterReleaseMarkdownForSite(body), DEPENDENCY_ONLY_RELEASE_NOTE);
  assert.equal(packageCountFromReleaseBody(body).packageCount, 0);
});

test('filterReleaseMarkdownForSite keeps heading-only notes and code examples', () => {
  const headingOnly = [
    '## @graphql-mesh/foo@1.0.0',
    '',
    '### Minor Changes',
    '',
    '#### First',
  ].join('\n');
  const kept = filterReleaseMarkdownForSite(headingOnly);
  assert.match(kept, /#### First/);
  assert.equal(packageCountFromReleaseBody(headingOnly).packageCount, 1);

  const indented = [
    '## @scope/pkg@1.0.0',
    '',
    '    #### Updated dependencies',
    '',
    'Keep this release note.',
  ].join('\n');
  const indentedFiltered = filterReleaseMarkdownForSite(indented);
  assert.match(indentedFiltered, /#### Updated dependencies/);
  assert.match(indentedFiltered, /Keep this release note/);

  const fenced = [
    '## @scope/pkg@1.0.0',
    '',
    '```md',
    '#### Updated dependencies',
    '',
    '- `@other/pkg@1.0.0`',
    '```',
    '',
    'Keep this too.',
  ].join('\n');
  const fencedFiltered = filterReleaseMarkdownForSite(fenced);
  assert.match(fencedFiltered, /#### Updated dependencies/);
  assert.match(fencedFiltered, /Keep this too/);
  assert.match(fencedFiltered, /```/);
});

test('datedReleasesForSite stores filtered bodies and matching package counts', () => {
  const rows = datedReleasesForSite([
    {
      tag_name: 'release-300',
      name: 'December 17, 2026',
      published_at: '2026-12-17T12:00:00Z',
      html_url: 'https://example.test/dec17',
      body: [
        '## @graphql-mesh/utils@0.108.5',
        '',
        '- Flatten pubsub payloads.',
        '',
        historicalDependencyOnly,
      ].join('\n'),
      draft: false,
    },
  ]);
  assert.equal(rows[0].packageCount, 1);
  assert.match(rows[0].body, /Flatten pubsub payloads/);
  assert.doesNotMatch(rows[0].body, /fusion-runtime@3\.0\.12/);
  assert.doesNotMatch(rows[0].body, /Updated dependencies/);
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
