import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildPackageChangelogIndex,
  collectChangelogs,
  datedReleasesForSite,
  DEPENDENCY_ONLY_RELEASE_NOTE,
  filterReleaseMarkdownForSite,
  hasReleaseTruncationFooter,
  isDatedAggregateBody,
  isDatedReleaseTag,
  listWorkspacePackages,
  normalizeReleaseMarkdown,
  packageCountFromReleaseBody,
  packageForChangelogSlug,
  packageReleaseMarkdownForSite,
  parsePackageTag,
  RELEASE_BODY_TRUNCATION_FOOTER,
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
  const fenced = ['```js', 'const re = /\\[/;', '-   literal', '```'].join('\n');
  assert.equal(normalizeReleaseMarkdown(fenced), fenced);
  assert.equal(normalizeReleaseMarkdown('Use `/\\[/` in the note.'), 'Use `/\\[/` in the note.');
  assert.equal(normalizeReleaseMarkdown('See \\[docs\\] and `/\\[/`.'), 'See [docs] and `/\\[/`.');
  const multiline = ['Use `', '/\\[/', '` now.'].join('\n');
  assert.equal(normalizeReleaseMarkdown(multiline), multiline);
  const indentedContinuation = ['Use `/\\[/', '    more', '` now.'].join('\n');
  assert.equal(normalizeReleaseMarkdown(indentedContinuation), indentedContinuation);
  const paragraphContinuation = ['Use `x \\[y', '    z` end'].join('\n');
  assert.equal(normalizeReleaseMarkdown(paragraphContinuation), paragraphContinuation);
  const listContinuation = ['- Use `x \\[y', '', '    z` end'].join('\n');
  assert.equal(normalizeReleaseMarkdown(listContinuation), listContinuation);
  assert.equal(
    normalizeReleaseMarkdown('    ## @scope/pkg@1.0.0\n\n    indented note.\n'),
    '    ## @scope/pkg@1.0.0\n\n    indented note.',
  );
  assert.equal(normalizeReleaseMarkdown('para\n\n    code \\[x\\]\n'), 'para\n\n    code \\[x\\]');
  assert.equal(
    normalizeReleaseMarkdown('## @scope/pkg@1.0.0\n    const re = /\\[/;\n'),
    '## @scope/pkg@1.0.0\n    const re = /\\[/;',
  );
  assert.equal(
    normalizeReleaseMarkdown('## @scope/pkg@1.0.0\n\n    const re = /\\[/;\n'),
    '## @scope/pkg@1.0.0\n\n    const re = /\\[/;',
  );
  assert.equal(
    normalizeReleaseMarkdown('### Patch Changes\n    const re = /\\[/;\n'),
    '### Patch Changes\n    const re = /\\[/;',
  );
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
  try {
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
      const packagesRoot = path.join(root, 'packages');
      fs.mkdirSync(packagesRoot);
      const result = await collectChangelogs(packagesRoot, {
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
      assert.equal(manifest.packageCount, 1);
      assert.equal(manifest.packages[0].name, '@graphql-mesh/compose-cli');
      assert.equal(manifest.packages[0].slug, 'compose-cli');
      assert.deepEqual(manifest.packages[0].releaseSlugs, ['release-1000']);
    } finally {
      if (prev === undefined) delete process.env.MESH_CHANGELOG_RELEASES_FIXTURE;
      else process.env.MESH_CHANGELOG_RELEASES_FIXTURE = prev;
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('listWorkspacePackages reads directory paths and skips dist copies', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-packages-'));
  try {
    const writePkg = (directory, name, extra = {}) => {
      const dir = path.join(root, directory);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, ...extra }));
    };
    writePkg('stitch', '@graphql-tools/stitch');
    writePkg('plugins/rate-limit', '@graphql-mesh/plugin-rate-limit');
    writePkg('legacy/cli', '@graphql-mesh/cli');
    writePkg('loaders/openapi', '@omnigraph/openapi');
    writePkg('legacy/handlers/openapi', '@graphql-mesh/openapi');
    writePkg('config-schema', '@graphql-mesh/config-schema', { private: true });
    writePkg('stitch/dist', '@graphql-tools/stitch');

    const packages = listWorkspacePackages(root);
    assert.deepEqual(
      packages.map(pkg => `${pkg.directory}:${pkg.name}`),
      [
        'legacy/cli:@graphql-mesh/cli',
        'legacy/handlers/openapi:@graphql-mesh/openapi',
        'plugins/rate-limit:@graphql-mesh/plugin-rate-limit',
        'stitch:@graphql-tools/stitch',
        'loaders/openapi:@omnigraph/openapi',
      ],
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('package changelog index keeps directory URLs and drops colliding short names', () => {
  const releases = [
    {
      tag_name: 'release-200',
      name: 'December 17, 2026',
      published_at: '2026-12-17T12:00:00Z',
      html_url: 'https://example.test/dec17',
      draft: false,
      body: [
        '## @graphql-tools/stitch@12.0.11',
        '',
        '### Patch Changes',
        '',
        '- Lean federation schedules.',
        '',
        '## @graphql-mesh/fusion-runtime@3.0.12',
        '',
        '### Patch Changes',
        '',
        '- Updated dependencies',
        '  - @graphql-tools/stitch@12.0.11',
        '',
        '## @graphql-mesh/plugin-rate-limit@0.111.0',
        '',
        '### Patch Changes',
        '',
        '- identifyFn support.',
      ].join('\n'),
    },
    {
      tag_name: 'release-100',
      name: 'December 16, 2026',
      published_at: '2026-12-16T12:00:00Z',
      html_url: 'https://example.test/dec16',
      draft: false,
      body: [
        '## @graphql-tools/batch-delegate@11.0.5',
        '',
        '### Patch Changes',
        '',
        '- Connect self-ref cycles.',
        '',
        '## @graphql-tools/batch-delegate@11.0.6',
        '',
        '### Patch Changes',
        '',
        '- Updated dependencies',
        '  - @graphql-tools/delegate@14.0.5',
        '',
        '## @omnigraph/openapi@0.1.0',
        '',
        '### Patch Changes',
        '',
        '- OpenAPI loader note.',
        '',
        '## @graphql-mesh/openapi@0.1.0',
        '',
        '### Patch Changes',
        '',
        '- Legacy OpenAPI note.',
      ].join('\n'),
    },
    {
      tag_name: 'release-50',
      name: 'Empty package day',
      published_at: '2026-12-01T12:00:00Z',
      html_url: 'https://example.test/empty',
      draft: false,
      body: [
        '## @graphql-mesh/cli@1.0.0',
        '',
        '### Patch Changes',
        '',
        '- Updated dependencies',
        '  - @graphql-mesh/utils@1.0.0',
      ].join('\n'),
    },
  ];
  const dated = datedReleasesForSite(releases);
  const packages = buildPackageChangelogIndex(releases, dated, [
    { name: '@graphql-tools/stitch', directory: 'stitch' },
    { name: '@graphql-mesh/plugin-rate-limit', directory: 'plugins/rate-limit' },
    { name: '@graphql-mesh/fusion-runtime', directory: 'fusion/runtime' },
    { name: '@graphql-tools/batch-delegate', directory: 'batch-delegate' },
    { name: '@omnigraph/openapi', directory: 'loaders/openapi' },
    { name: '@graphql-mesh/openapi', directory: 'legacy/handlers/openapi' },
    { name: '@graphql-mesh/cli', directory: 'legacy/cli' },
    { name: '@graphql-mesh/transform-rate-limit', directory: 'legacy/transforms/rate-limit' },
  ]);

  const stitch = packageForChangelogSlug(packages, 'stitch');
  assert.equal(stitch?.name, '@graphql-tools/stitch');
  assert.deepEqual(stitch?.releaseSlugs, ['release-200']);

  const rateLimit = packageForChangelogSlug(packages, 'plugins/rate-limit');
  assert.equal(rateLimit?.name, '@graphql-mesh/plugin-rate-limit');
  assert.equal(packageForChangelogSlug(packages, 'rate-limit'), undefined);

  assert.equal(packageForChangelogSlug(packages, 'legacy/cli')?.name, '@graphql-mesh/cli');
  assert.deepEqual(packageForChangelogSlug(packages, 'legacy/cli')?.releaseSlugs, []);

  assert.equal(
    packageForChangelogSlug(packages, 'fusion/runtime')?.name,
    '@graphql-mesh/fusion-runtime',
  );
  assert.deepEqual(packageForChangelogSlug(packages, 'fusion/runtime')?.releaseSlugs, []);

  assert.equal(packageForChangelogSlug(packages, 'openapi'), undefined);
  assert.equal(packageForChangelogSlug(packages, 'loaders/openapi')?.name, '@omnigraph/openapi');
  assert.equal(
    packageForChangelogSlug(packages, 'legacy/handlers/openapi')?.name,
    '@graphql-mesh/openapi',
  );
  assert.equal(packageForChangelogSlug(packages, 'missing-package'), undefined);
  assert.equal(packageForChangelogSlug(packages, 'release-200'), undefined);

  const batch = packageForChangelogSlug(packages, 'batch-delegate');
  assert.deepEqual(batch?.releaseSlugs, ['release-100']);
  const batchNotes = packageReleaseMarkdownForSite(
    releases[1].body,
    '@graphql-tools/batch-delegate',
  );
  assert.match(batchNotes, /batch-delegate@11\.0\.5/);
  assert.match(batchNotes, /Connect self-ref cycles/);
  assert.doesNotMatch(batchNotes, /batch-delegate@11\.0\.6/);
  assert.doesNotMatch(batchNotes, /Updated dependencies/);

  const stitchNotes = packageReleaseMarkdownForSite(releases[0].body, '@graphql-tools/stitch');
  assert.match(stitchNotes, /Lean federation schedules/);
  assert.doesNotMatch(stitchNotes, /fusion-runtime/);
  assert.doesNotMatch(stitchNotes, /plugin-rate-limit/);
});

test('historical package without a workspace directory uses a unique short name', () => {
  const releases = [
    {
      tag_name: 'release-10',
      body: '## @graphql-mesh/serve-cli@1.0.0\n\n### Patch Changes\n\n- Serve note.\n',
      draft: false,
    },
    {
      tag_name: 'release-11',
      body: '## @omnigraph/grpc@1.0.0\n\n### Patch Changes\n\n- Removed loader note.\n',
      draft: false,
    },
  ];
  const dated = datedReleasesForSite(
    releases.map(release => ({
      ...release,
      published_at: '2026-01-01T00:00:00Z',
      html_url: 'https://example.test/hist',
    })),
  );
  const packages = buildPackageChangelogIndex(releases, dated, [
    { name: '@graphql-mesh/grpc', directory: 'legacy/handlers/grpc' },
  ]);
  assert.equal(packageForChangelogSlug(packages, 'serve-cli')?.name, '@graphql-mesh/serve-cli');
  assert.equal(packageForChangelogSlug(packages, 'grpc'), undefined);
  assert.equal(packageForChangelogSlug(packages, 'omnigraph/grpc')?.name, '@omnigraph/grpc');
  assert.equal(
    packageForChangelogSlug(packages, 'legacy/handlers/grpc')?.name,
    '@graphql-mesh/grpc',
  );
  assert.deepEqual(packageForChangelogSlug(packages, 'legacy/handlers/grpc')?.releaseSlugs, []);
});

test('splitAggregateReleaseBody reads a package heading after a list-fence container exit', () => {
  const body = [
    '## @scope/a@1.0.0',
    '',
    '- Example:',
    '',
    '    ```js',
    '    const x = 1;',
    '',
    '## @scope/b@1.0.0',
    '',
    'B notes.',
  ].join('\n');
  const sections = splitAggregateReleaseBody(body);
  assert.deepEqual(
    sections.map(section => `${section.name}@${section.version}`),
    ['@scope/a@1.0.0', '@scope/b@1.0.0'],
  );
  assert.match(sections[0].content, /const x = 1/);
  assert.doesNotMatch(sections[0].content, /B notes/);
  assert.match(sections[1].content, /B notes/);
  const filtered = filterReleaseMarkdownForSite(
    [
      '## @scope/a@1.0.0',
      '',
      '- Example:',
      '',
      '    ```js',
      '    const x = 1;',
      '',
      '#### Updated dependencies',
      '',
      '- @other/pkg@1.0.0',
      '',
      '## @scope/b@1.0.0',
      '',
      'B notes.',
    ].join('\n'),
  );
  assert.match(filtered, /## @scope\/a@1\.0\.0/);
  assert.match(filtered, /## @scope\/b@1\.0\.0/);
  assert.match(filtered, /B notes/);
  assert.doesNotMatch(filtered, /Updated dependencies/);
  assert.doesNotMatch(filtered, /@other\/pkg@1\.0\.0/);
  assert.equal(
    normalizeReleaseMarkdown(
      ['- Example:', '', '    ```js', '    const x = 1;', '', '-   Next item'].join('\n'),
    ),
    ['- Example:', '', '    ```js', '    const x = 1;', '', '- Next item'].join('\n'),
  );
});

test('splitAggregateReleaseBody accepts prerelease and build metadata in one heading', () => {
  const body = [
    '## @scope/a@1.0.0',
    '',
    'A notes.',
    '',
    '## @scope/pkg@1.2.3-rc.1+build.1',
    '',
    'B notes.',
  ].join('\n');
  const sections = splitAggregateReleaseBody(body);
  assert.deepEqual(
    sections.map(section => `${section.name}@${section.version}`),
    ['@scope/a@1.0.0', '@scope/pkg@1.2.3-rc.1+build.1'],
  );
  assert.match(sections[0].content, /A notes/);
  assert.doesNotMatch(sections[0].content, /B notes/);
  assert.match(sections[1].content, /B notes/);
});

test('stripUpdatedDependencies drops a dependency block after a closed fence', () => {
  const markdown = [
    '```js',
    'const x = 1;',
    '```',
    '',
    'Keep me.',
    '',
    '#### Updated dependencies',
    '',
    '- @other/pkg@1.0.0',
  ].join('\n');
  const stripped = stripUpdatedDependencies(markdown);
  assert.match(stripped, /const x = 1/);
  assert.match(stripped, /Keep me/);
  assert.doesNotMatch(stripped, /Updated dependencies/);
  assert.doesNotMatch(stripped, /@other\/pkg@1\.0\.0/);
});

test('splitAggregateReleaseBody keeps a fenced heading inside a sibling list item', () => {
  const body = [
    '## @scope/a@1.0.0',
    '',
    '- First',
    '',
    ' - Next',
    '',
    '  ```md',
    '## @scope/hidden@9.9.9',
    'hidden notes',
    '  ```',
    '',
    'After.',
  ].join('\n');
  const sections = splitAggregateReleaseBody(body);
  assert.deepEqual(
    sections.map(section => `${section.name}@${section.version}`),
    ['@scope/a@1.0.0'],
  );
  assert.match(sections[0].content, /## @scope\/hidden@9\.9\.9/);
  assert.match(sections[0].content, /After/);
});

test('splitAggregateReleaseBody ignores package headings inside fences', () => {
  const body = [
    '## @graphql-mesh/cli@1.0.0',
    '',
    'Example:',
    '',
    '```md',
    '## @scope/example@1.0.0',
    'inside fence',
    '```',
    '',
    'After fence.',
  ].join('\n');
  const sections = splitAggregateReleaseBody(body);
  assert.equal(sections.length, 1);
  assert.equal(sections[0].name, '@graphql-mesh/cli');
  assert.match(sections[0].content, /## @scope\/example@1\.0\.0/);
  assert.match(sections[0].content, /After fence/);
  const filtered = filterReleaseMarkdownForSite(body);
  assert.match(filtered, /After fence/);
  assert.doesNotMatch(filtered, /## @scope\/example@1\.0\.0[\s\S]*## @graphql-mesh/);
});

test('packageReleaseMarkdownForSite keeps leading code indentation', () => {
  const body = [
    '## @graphql-mesh/cli@1.0.0',
    '',
    '    #### Updated dependencies',
    '',
    'Keep this release note.',
  ].join('\n');
  const markdown = packageReleaseMarkdownForSite(body, '@graphql-mesh/cli');
  assert.match(markdown, /^## @graphql-mesh\/cli@1\.0\.0\n\n    #### Updated dependencies/m);
  assert.match(markdown, /Keep this release note/);
});

test('filterReleaseMarkdownForSite keeps authored Updated dependencies prose', () => {
  const body = [
    '## @graphql-mesh/cli@1.0.0',
    '',
    '### Patch Changes',
    '',
    '#### Updated dependencies',
    '',
    'Run the migration before upgrading.',
  ].join('\n');
  const filtered = filterReleaseMarkdownForSite(body);
  assert.match(filtered, /#### Updated dependencies/);
  assert.match(filtered, /Run the migration before upgrading/);
  assert.notEqual(filtered, DEPENDENCY_ONLY_RELEASE_NOTE);
});

test('packageCountFromReleaseBody counts distinct retained packages', () => {
  const body = ['## @scope/pkg@1.0.0', '', 'First.', '', '## @scope/pkg@1.1.0', '', 'Second.'].join(
    '\n',
  );
  assert.equal(packageCountFromReleaseBody(body).packageCount, 1);
  assert.equal(splitAggregateReleaseBody(filterReleaseMarkdownForSite(body)).length, 2);
});

test('splitAggregateReleaseBody ignores a contact heading and a list-item fence closer', () => {
  const body = [
    '## @graphql-mesh/cli@1.0.0',
    '',
    '- Example:',
    '',
    '    ```md',
    '    ## @graphql-mesh/hidden@9.9.9',
    '  ```',
    '',
    '## Contact support@example.com',
    '',
    'Write to support.',
    '',
    '## @graphql-mesh/cli@1.0.1',
    '',
    'Real note.',
  ].join('\n');
  const sections = splitAggregateReleaseBody(body);
  assert.deepEqual(
    sections.map(section => `${section.name}@${section.version}`),
    ['@graphql-mesh/cli@1.0.0', '@graphql-mesh/cli@1.0.1'],
  );
  assert.match(sections[0].content, /Contact support@example.com/);
  assert.match(sections[0].content, /Write to support/);
});

test('filterReleaseMarkdownForSite keeps a quoted truncation marker and fenced category heading', () => {
  const body = [
    '## @graphql-mesh/cli@1.0.0',
    '',
    '```md',
    'Release notes truncated to fit GitHub’s 125000-character limit',
    '### Patch Changes',
    '## Example',
    '```',
    '',
    '#### Updated dependencies',
    '',
    '- @graphql-mesh/utils@1.0.0',
    '',
    'Still here.',
  ].join('\n');
  const filtered = filterReleaseMarkdownForSite(body);
  assert.match(filtered, /Release notes truncated/);
  assert.match(filtered, /### Patch Changes/);
  assert.match(filtered, /## Example/);
  assert.match(filtered, /Still here/);
  assert.equal(packageCountFromReleaseBody(body).packageCountClipped, false);
});

test('hasReleaseTruncationFooter requires the producer footer to start at column zero', () => {
  const producer = [
    '## @graphql-mesh/cli@1.0.0',
    '',
    'Kept.',
    '',
    '---',
    '',
    RELEASE_BODY_TRUNCATION_FOOTER,
  ].join('\n');
  assert.equal(hasReleaseTruncationFooter(producer), true);
  assert.equal(packageCountFromReleaseBody(producer).packageCountClipped, true);

  const indented = [
    '## @graphql-mesh/cli@1.0.0',
    '',
    'Kept.',
    '',
    `    ${RELEASE_BODY_TRUNCATION_FOOTER}`,
  ].join('\n');
  assert.equal(hasReleaseTruncationFooter(indented), false);
  assert.equal(packageCountFromReleaseBody(indented).packageCountClipped, false);
  const filtered = filterReleaseMarkdownForSite(indented);
  assert.match(filtered, /Kept/);
  assert.match(
    filtered,
    new RegExp(
      `^ {4}${RELEASE_BODY_TRUNCATION_FOOTER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`,
      'm',
    ),
  );
});

test('datedReleasesForSite skips a dated tag that is not an aggregate body', () => {
  const rows = datedReleasesForSite([
    {
      tag_name: 'release-42',
      name: 'Maintenance',
      published_at: '2026-01-01T00:00:00Z',
      html_url: 'https://example.test/maintenance',
      body: 'Maintenance notice',
      draft: false,
    },
    {
      tag_name: 'release-44',
      name: 'Quoted marker',
      published_at: '2026-01-01T00:00:00Z',
      html_url: 'https://example.test/quoted',
      body: 'See <!-- mesh-aggregate:@graphql-mesh/cli@1.0.0 --> in the notes.',
      draft: false,
    },
    {
      tag_name: 'release-43',
      name: 'Historical aggregate',
      published_at: '2026-01-02T00:00:00Z',
      html_url: 'https://example.test/hist',
      body: '## @graphql-mesh/cli@1.0.0\n\nHistorical note.\n',
      draft: false,
    },
    {
      tag_name: 'release-45',
      name: 'Publisher aggregate',
      published_at: '2026-01-03T00:00:00Z',
      html_url: 'https://example.test/pub',
      body: '<!-- mesh-aggregate:@graphql-mesh/cli@1.0.0 -->\n\n## @graphql-mesh/cli@1.0.0\n\nPublished note.\n',
      draft: false,
    },
  ]);
  assert.equal(isDatedAggregateBody('See <!-- mesh-aggregate:@x@1.0.0 --> later.'), false);
  assert.equal(isDatedAggregateBody('<!-- mesh-aggregate:@graphql-mesh/cli@1.0.0 -->\n'), true);
  assert.equal(isDatedAggregateBody('<!-- mesh-aggregate:unfinished'), false);
  assert.equal(isDatedAggregateBody('    ## @scope/pkg@1.0.0\n\n    indented note.\n'), false);
  assert.deepEqual(
    rows.map(row => row.slug),
    ['release-45', 'release-43'],
  );
});

test('historical package slug does not reuse a taken workspace directory', () => {
  const releases = [
    {
      tag_name: 'release-1',
      body: '## @legacy/cli@1.0.0\n\nHistorical note.\n',
      draft: false,
      published_at: '2026-01-01T00:00:00Z',
      html_url: 'https://example.test/hist',
    },
  ];
  const dated = datedReleasesForSite(releases);
  const packages = buildPackageChangelogIndex(releases, dated, [
    { name: '@graphql-mesh/cli', directory: 'legacy/cli' },
  ]);
  assert.equal(packageForChangelogSlug(packages, 'legacy/cli')?.name, '@graphql-mesh/cli');
  const historical = packages.find(pkg => pkg.name === '@legacy/cli');
  assert.ok(historical);
  assert.notEqual(historical.slug, 'legacy/cli');
  assert.equal(packageForChangelogSlug(packages, historical.slug)?.name, '@legacy/cli');
});

test('stripUpdatedDependencies keeps authored legacy bullets and indented category examples', () => {
  const prose = [
    '### Patch Changes',
    '',
    '- Updated dependencies to support the new API.',
    '  Keep this continuation.',
    '',
    '- real note',
  ].join('\n');
  const kept = stripUpdatedDependencies(prose);
  assert.match(kept, /Updated dependencies to support the new API/);
  assert.match(kept, /Keep this continuation/);
  assert.match(kept, /real note/);

  const indented = [
    '### Patch Changes',
    '',
    '- real note',
    '',
    '    ### Patch Changes',
    '    example only',
    '',
    '- Updated dependencies []:',
    '  - @graphql-mesh/bar@1.0.0',
  ].join('\n');
  const stripped = stripUpdatedDependencies(indented);
  assert.match(stripped, /real note/);
  assert.match(stripped, /    ### Patch Changes/);
  assert.match(stripped, /example only/);
  assert.doesNotMatch(stripped, /Updated dependencies \[\]/);
});

test('unscoped historical slug does not reuse an ambiguous short name', () => {
  const releases = [
    {
      tag_name: 'release-1',
      body: '## cli@1.0.0\n\nUnscoped note.\n\n## @other/cli@1.0.0\n\nScoped note.\n',
      draft: false,
      published_at: '2026-01-01T00:00:00Z',
      html_url: 'https://example.test/hist',
    },
  ];
  const dated = datedReleasesForSite(releases);
  const packages = buildPackageChangelogIndex(releases, dated, []);
  assert.equal(packageForChangelogSlug(packages, 'cli'), undefined);
  const unscoped = packages.find(pkg => pkg.name === 'cli');
  const scoped = packages.find(pkg => pkg.name === '@other/cli');
  assert.ok(unscoped);
  assert.ok(scoped);
  assert.notEqual(unscoped.slug, 'cli');
  assert.equal(packageForChangelogSlug(packages, unscoped.slug)?.name, 'cli');
  assert.equal(packageForChangelogSlug(packages, scoped.slug)?.name, '@other/cli');
});
