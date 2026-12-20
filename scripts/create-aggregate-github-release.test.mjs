import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  aggregateRunMarker,
  clipReleaseBody,
  closeOpenFence,
  getChangelogEntry,
  GITHUB_RELEASE_BODY_LIMIT,
  GITHUB_RELEASE_BODY_SOFT_LIMIT,
  isChangelogVersionHeading,
  isPublisherAggregateRelease,
  listReleases,
  main,
  packageCanSupplyNotes,
  packagesMissingAggregateNotes,
  parseFenceLine,
  parsePendingAggregateMarker,
  parseRecoveryRecord,
  parseRecoveryRecordState,
  pendingAggregateDrafts,
  pendingAggregateMarker,
  pendingPackagesFromReleases,
  pendingPackagesStillOpen,
  publishedPackagesMarker,
  readRecoveryRecord,
  recoveryRecordBody,
  RELEASE_BODY_TRUNCATION_NOTICE,
  releasedPackageKeys,
  resolveReleaseTag,
  retainedPendingPackages,
  unionPublishedPackages,
  writeRecoveryRecord,
} from './create-aggregate-github-release.mjs';

test('getChangelogEntry extracts a version section', () => {
  const md = [
    '# pkg',
    '',
    '## 2.0.0',
    '',
    '### Major Changes',
    '',
    '- breaking',
    '',
    '## 1.0.0',
    '',
    '### Minor Changes',
    '',
    '- first',
    '',
  ].join('\n');
  const entry = getChangelogEntry(md, '2.0.0');
  assert.ok(entry);
  assert.match(entry.content, /breaking/);
  assert.doesNotMatch(entry.content, /first/);
});

test('getChangelogEntry keeps numbered content headings and fenced version-like lines', () => {
  const md = [
    '# pkg',
    '',
    '## 2.0.0',
    '',
    '## 1. Upgrade steps',
    '',
    '- do the thing',
    '',
    '```md',
    '## 9.9.9',
    '```',
    '',
    '~~~md',
    '## 8.8.8',
    '~~~',
    '',
    '## 1.0.0',
    '',
    '- older',
    '',
  ].join('\n');
  const entry = getChangelogEntry(md, '2.0.0');
  assert.ok(entry);
  assert.match(entry.content, /Upgrade steps/);
  assert.match(entry.content, /do the thing/);
  assert.match(entry.content, /## 9\.9\.9/);
  assert.match(entry.content, /## 8\.8\.8/);
  assert.doesNotMatch(entry.content, /older/);
});

test('parseFenceLine rejects inline code spans that look like fences', () => {
  assert.equal(parseFenceLine('```example```'), null);
  assert.deepEqual(parseFenceLine('```md'), { char: '`', len: 3, infoEmpty: false, indent: 0 });
  assert.deepEqual(parseFenceLine('```'), { char: '`', len: 3, infoEmpty: true, indent: 0 });
  assert.deepEqual(parseFenceLine('~~~~'), { char: '~', len: 4, infoEmpty: true, indent: 0 });
});

test('parseFenceLine ignores indented-code-block fence lookalikes', () => {
  assert.equal(parseFenceLine('    ```ts'), null);
  assert.equal(parseFenceLine('\t```ts'), null);
  assert.deepEqual(parseFenceLine('   ```ts'), {
    char: '`',
    len: 3,
    infoEmpty: false,
    indent: 3,
  });
  assert.deepEqual(parseFenceLine('    ```ts', 7), {
    char: '`',
    len: 3,
    infoEmpty: false,
    indent: 4,
  });
});

test('getChangelogEntry ignores unbalanced indented fence lookalikes', () => {
  const md = [
    '# pkg',
    '',
    '## 2.0.0',
    '',
    '    ```ts',
    '    const x = 1',
    '',
    '## 1.0.0',
    '',
    '- older',
    '',
  ].join('\n');
  const entry = getChangelogEntry(md, '2.0.0');
  assert.ok(entry);
  assert.match(entry.content, /const x = 1/);
  assert.doesNotMatch(entry.content, /older/);
});

test('getChangelogEntry keeps list-item fences', () => {
  const md = [
    '# pkg',
    '',
    '## 2.0.0',
    '',
    '- example:',
    '',
    '    ```md',
    '    ## 9.9.9',
    '    ```',
    '',
    '## 1.0.0',
    '',
    '- older',
    '',
  ].join('\n');
  const entry = getChangelogEntry(md, '2.0.0');
  assert.ok(entry);
  assert.match(entry.content, /## 9\.9\.9/);
  assert.doesNotMatch(entry.content, /older/);
});

test('getChangelogEntry finds the heading outside fenced examples', () => {
  const md = [
    '# pkg',
    '',
    '## 2.0.0',
    '',
    '```md',
    '## 1.0.0',
    '```',
    '',
    '- newer notes',
    '',
    '## 1.0.0',
    '',
    '- older notes',
    '',
    '## 0.9.0',
    '',
    '- oldest',
    '',
  ].join('\n');
  const v1 = getChangelogEntry(md, '1.0.0');
  assert.ok(v1);
  assert.match(v1.content, /older notes/);
  assert.doesNotMatch(v1.content, /oldest/);
  const v2 = getChangelogEntry(md, '2.0.0');
  assert.ok(v2);
  assert.match(v2.content, /newer notes/);
  assert.doesNotMatch(v2.content, /older notes/);
});

test('resolveReleaseTag requires release-<digits> overrides', () => {
  assert.equal(resolveReleaseTag(undefined, 42), 'release-42');
  assert.equal(resolveReleaseTag('release-99'), 'release-99');
  assert.throws(() => resolveReleaseTag('custom'), /release-<digits>/);
});

test('getChangelogEntry ignores indented list-like lines inside indented code', () => {
  const md = [
    '# pkg',
    '',
    '## 2.0.0',
    '',
    '    - not a list item',
    '    ```ts',
    '',
    '## 1.0.0',
    '',
    '- older notes',
    '',
  ].join('\n');
  const entry = getChangelogEntry(md, '2.0.0');
  assert.ok(entry);
  assert.match(entry.content, /not a list item/);
  assert.doesNotMatch(entry.content, /older notes/);
});

test('getChangelogEntry ends an unclosed list fence when the list ends', () => {
  const md = [
    '## 2.0.0',
    '',
    '- Example:',
    '',
    '  ```js',
    '  const x = 1;',
    '',
    '## 1.0.0',
    '',
    'Older notes.',
    '',
  ].join('\n');
  const entry = getChangelogEntry(md, '2.0.0');
  assert.ok(entry);
  assert.match(entry.content, /const x = 1/);
  assert.doesNotMatch(entry.content, /Older notes/);
  assert.doesNotMatch(entry.content, /## 1\.0\.0/);
});

test('getChangelogEntry ends a list fence when a shallower sibling item starts', () => {
  const md = [
    '## 2.0.0',
    '',
    '- Example:',
    '',
    '  ```js',
    '  const x = 1;',
    '',
    '- Next',
    '',
    '  ## 1.0.0',
    '',
    'Older notes.',
    '',
    '## 0.9.0',
    '',
    'Oldest.',
    '',
  ].join('\n');
  const entry = getChangelogEntry(md, '2.0.0');
  assert.ok(entry);
  assert.match(entry.content, /const x = 1/);
  assert.match(entry.content, /Next/);
  assert.match(entry.content, /## 1\.0\.0/);
  assert.match(entry.content, /Older notes/);
  assert.doesNotMatch(entry.content, /Oldest/);
  assert.doesNotMatch(entry.content, /## 0\.9\.0/);
});

test('getChangelogEntry treats a wider sibling marker as the same list', () => {
  const md = ['## 2.0.0', '', '9. First', '', '10. Next', '', '   ## 1.0.0', '', 'Older.', ''].join(
    '\n',
  );
  const entry = getChangelogEntry(md, '2.0.0');
  assert.ok(entry);
  assert.match(entry.content, /First/);
  assert.match(entry.content, /Next/);
  assert.doesNotMatch(entry.content, /Older/);
  assert.doesNotMatch(entry.content, /## 1\.0\.0/);
});

test('getChangelogEntry treats a marker before the parent content indent as a sibling', () => {
  const md = ['## 2.0.0', '', '- First', '', ' - Next', '', '  ## 1.0.0', '', 'Older.', ''].join(
    '\n',
  );
  const entry = getChangelogEntry(md, '2.0.0');
  assert.ok(entry);
  assert.match(entry.content, /First/);
  assert.match(entry.content, /Next/);
  assert.doesNotMatch(entry.content, /Older/);
  assert.doesNotMatch(entry.content, /## 1\.0\.0/);
});

test('getChangelogEntry keeps a parent-list version heading after a nested item', () => {
  const md = [
    '## 2.0.0',
    '',
    '- Parent',
    '  - Child',
    '  ## 1.0.0',
    '  Still parent notes.',
    '',
    '## 1.0.0',
    '',
    'Older.',
    '',
  ].join('\n');
  const entry = getChangelogEntry(md, '2.0.0');
  assert.ok(entry);
  assert.match(entry.content, /Still parent notes/);
  assert.doesNotMatch(entry.content, /Older/);
});

test('getChangelogEntry keeps leading indentation on the first note line', () => {
  const md = ['## 2.0.0', '', '    const x = 1;', '', '## 1.0.0', '', 'Older.', ''].join('\n');
  const entry = getChangelogEntry(md, '2.0.0');
  assert.ok(entry);
  assert.equal(entry.content, '    const x = 1;');
});

test('getChangelogEntry keeps a list-item version heading inside the current release', () => {
  const md = [
    '## 1.0.0',
    '',
    '- Example',
    '  ## 1.0.0',
    '',
    'Real note.',
    '',
    '## 0.9.0',
    '',
    'Older.',
    '',
  ].join('\n');
  const entry = getChangelogEntry(md, '1.0.0');
  assert.ok(entry);
  assert.match(entry.content, /## 1\.0\.0/);
  assert.match(entry.content, /Real note/);
  assert.doesNotMatch(entry.content, /Older/);
});

test('getChangelogEntry does not let fence contents raise closer indent', () => {
  const md = [
    '## 2.0.0',
    '',
    '```md',
    '- fake list',
    '    ```',
    '## 1.0.1',
    '',
    'should stay in 2.0.0',
    '```',
    '',
    'still in 2.0.0',
    '',
    '## 1.0.0',
    '',
    'older',
    '',
  ].join('\n');
  const entry = getChangelogEntry(md, '2.0.0');
  assert.ok(entry);
  assert.match(entry.content, /should stay in 2\.0\.0/);
  assert.match(entry.content, /still in 2\.0\.0/);
  assert.doesNotMatch(entry.content, /older/);
});

test('getChangelogEntry does not treat indented code as a version heading', () => {
  const md = [
    '## 2.0.0',
    '',
    '    ## 1.0.0',
    '',
    'Current instructions.',
    '',
    '## 1.0.0',
    '',
    'Older notes.',
    '',
  ].join('\n');
  const entry = getChangelogEntry(md, '2.0.0');
  assert.ok(entry);
  assert.match(entry.content, /Current instructions/);
  assert.match(entry.content, /## 1\.0\.0/);
  assert.doesNotMatch(entry.content, /Older notes/);
  const v1 = getChangelogEntry(md, '1.0.0');
  assert.ok(v1);
  assert.match(v1.content, /Older notes/);
  const startScan = [
    '    ## 1.0.0',
    '',
    'Code example only.',
    '',
    '## 1.0.0',
    '',
    'Older notes.',
    '',
  ].join('\n');
  const started = getChangelogEntry(startScan, '1.0.0');
  assert.ok(started);
  assert.match(started.content, /Older notes/);
  assert.doesNotMatch(started.content, /Code example only/);
});

test('getChangelogEntry does not treat inline code spans as opening fences', () => {
  const md = [
    '# pkg',
    '',
    '## 2.0.0',
    '',
    '- see ```example```',
    '',
    '```example```',
    '',
    '## 1.0.0',
    '',
    '- older',
    '',
  ].join('\n');
  const entry = getChangelogEntry(md, '2.0.0');
  assert.ok(entry);
  assert.match(entry.content, /see ```example```/);
  assert.match(entry.content, /^```example```$/m);
  assert.doesNotMatch(entry.content, /older/);
});

test('isPublisherAggregateRelease requires dated tag and leading marker', () => {
  const marker = publishedPackagesMarker([{ name: '@a/pkg', version: '1.0.0' }]);
  assert.equal(
    isPublisherAggregateRelease(
      { tag_name: 'release-1', body: `${marker}\n\n## @a/pkg@1.0.0\n`, draft: false },
      marker,
    ),
    true,
  );
  assert.equal(
    isPublisherAggregateRelease(
      { tag_name: '@a/pkg@1.0.0', body: `${marker}\n\nnotes`, draft: false },
      marker,
    ),
    false,
  );
  assert.equal(
    isPublisherAggregateRelease(
      {
        tag_name: 'release-2',
        body: `## @other@1.0.0\n\nquoted ${marker} in prose\n`,
        draft: false,
      },
      marker,
    ),
    false,
  );
  assert.equal(
    isPublisherAggregateRelease(
      { tag_name: 'release-3', body: `${marker}\n`, draft: true },
      marker,
    ),
    false,
  );
});

test('clipReleaseBody leaves short bodies alone', () => {
  const { body, clipped } = clipReleaseBody('hello');
  assert.equal(clipped, false);
  assert.equal(body, 'hello');
});

test('clipReleaseBody truncates oversized bodies under the GitHub limit', () => {
  const sections = [];
  for (let i = 0; i < 200; i++) {
    sections.push(`## @scope/pkg-${i}@1.0.0\n\n${'x'.repeat(800)}`);
  }
  const full = sections.join('\n\n');
  assert.ok(full.length > GITHUB_RELEASE_BODY_LIMIT);
  const { body, clipped } = clipReleaseBody(full);
  assert.equal(clipped, true);
  assert.ok(body.length <= GITHUB_RELEASE_BODY_LIMIT);
  assert.ok(body.length <= GITHUB_RELEASE_BODY_SOFT_LIMIT + 200);
  assert.match(body, /truncated/);
  assert.match(
    body,
    new RegExp(RELEASE_BODY_TRUNCATION_NOTICE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
  );
});

test('clipReleaseBody closes an open fence before the truncation notice', () => {
  const body = ['Intro', '', '```js', 'const value = 1;'.repeat(40), '```', '', 'After.'].join(
    '\n',
  );
  const { body: clipped, clipped: wasClipped } = clipReleaseBody(body, 180);
  assert.equal(wasClipped, true);
  assert.ok(clipped.length <= 180);
  const noticeAt = clipped.indexOf(RELEASE_BODY_TRUNCATION_NOTICE);
  assert.ok(noticeAt > 0);
  const beforeNotice = clipped.slice(0, noticeAt);
  assert.equal((beforeNotice.match(/```/g) || []).length % 2, 0);
  assert.match(clipped, /```\n\n---\n\n/);
});

test('clipReleaseBody does not cut at a version heading inside a fence', () => {
  const notice = `\n\n---\n\n${RELEASE_BODY_TRUNCATION_NOTICE}\n`;
  const visible = `## @scope/keep@1.0.0\n\n${'keep note. '.repeat(16)}\n\n`;
  const fenced = [
    '```md',
    '## @scope/example@9.9.9',
    'text after the fenced heading stays.',
    '```',
  ].join('\n');
  const later = `\n\n## @scope/later@1.0.0\n\n${'Later note. '.repeat(20)}\n`;
  const body = `${visible}${fenced}${later}`;
  const budget = visible.length + fenced.length + 4;
  const limit = budget + notice.length;
  assert.ok(body.indexOf('## @scope/example@9.9.9') > budget * 0.5);
  assert.ok(visible.length + fenced.length <= budget);
  assert.ok(body.length > limit);
  const { body: clipped, clipped: wasClipped } = clipReleaseBody(body, limit);
  assert.equal(wasClipped, true);
  assert.match(clipped, /text after the fenced heading stays/);
  assert.doesNotMatch(clipped, /Later note/);
});

test('clipReleaseBody closes a list-item fence at the opener indent', () => {
  const body = [
    '- Example',
    '',
    '  ```js',
    `  ${'const value = 1;'.repeat(30)}`,
    '  ```',
    '',
    'After.',
  ].join('\n');
  const { body: clipped, clipped: wasClipped } = clipReleaseBody(body, 180);
  assert.equal(wasClipped, true);
  assert.ok(clipped.length <= 180);
  const noticeAt = clipped.indexOf(RELEASE_BODY_TRUNCATION_NOTICE);
  assert.ok(noticeAt > 0);
  const beforeNotice = clipped.slice(0, noticeAt);
  assert.match(beforeNotice, /\n {2}```\n/);
  assert.doesNotMatch(beforeNotice, /\n```\n/);
});

test('closeOpenFence closes a fence left open at the end of a changelog entry', () => {
  assert.equal(closeOpenFence('note\n\n```js\nconst x = 1;'), 'note\n\n```js\nconst x = 1;\n```');
  assert.equal(
    closeOpenFence('note\n\n```js\nconst x = 1;\n```'),
    'note\n\n```js\nconst x = 1;\n```',
  );
});

test('packagesMissingAggregateNotes recovers current versions absent from dated Releases', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mesh-aggregate-'));
  writeFileSync(join(dir, 'CHANGELOG.md'), '## 2.0.0\n\nNew notes.\n\n## 1.0.0\n\nOld notes.\n');
  const releases = [
    {
      tag_name: 'release-1',
      draft: false,
      body: '<!-- mesh-aggregate:@a/pkg@1.0.0 -->\n\n## @a/pkg@1.0.0\n\nNote.\n',
    },
    {
      tag_name: 'release-2',
      draft: true,
      body: '<!-- mesh-aggregate:@a/pkg@2.0.0 -->\n',
    },
  ];
  assert.deepEqual([...releasedPackageKeys(releases)], ['@a/pkg@1.0.0']);
  assert.deepEqual(
    packagesMissingAggregateNotes(
      [{ dir, packageJson: { name: '@a/pkg', version: '2.0.0' } }],
      releases,
    ),
    [{ name: '@a/pkg', version: '2.0.0' }],
  );
  assert.deepEqual(
    parsePendingAggregateMarker(
      pendingAggregateMarker([{ name: '@b/pkg', version: '1.2.3-rc.1+build.1' }]),
    ),
    [{ name: '@b/pkg', version: '1.2.3-rc.1+build.1' }],
  );
  assert.deepEqual(
    unionPublishedPackages(
      [{ name: '@a/pkg', version: '1.0.0' }],
      [
        { name: '@a/pkg', version: '1.0.0' },
        { name: '@b/pkg', version: '2.0.0' },
      ],
    ),
    [
      { name: '@a/pkg', version: '1.0.0' },
      { name: '@b/pkg', version: '2.0.0' },
    ],
  );
});

test('getChangelogEntry stops at a prerelease heading with build metadata', () => {
  const md = ['## 2.0.0', '', 'New notes.', '', '## 1.2.3-rc.1+build.1', '', 'Old notes.', ''].join(
    '\n',
  );
  assert.equal(isChangelogVersionHeading('## 1.2.3-rc.1+build.1'), true);
  const entry = getChangelogEntry(md, '2.0.0');
  assert.ok(entry);
  assert.match(entry.content, /New notes/);
  assert.doesNotMatch(entry.content, /Old notes/);
});

test('releasedPackageKeys ignores quoted markers and fenced headings', () => {
  const releases = [
    {
      tag_name: 'release-1',
      draft: false,
      body: [
        '<!-- mesh-aggregate:@a/pkg@1.0.0 -->',
        '',
        '## @a/pkg@1.0.0',
        '',
        'See <!-- mesh-aggregate:@scope/b@2.0.0 --> later.',
        '',
        '```md',
        '## @scope/b@2.0.0',
        '```',
        '',
      ].join('\n'),
    },
    {
      tag_name: 'release-2',
      draft: false,
      body: [
        '```md',
        '## @scope/c@3.0.0',
        '```',
        '',
        '## @scope/d@4.0.0',
        '',
        'Historical.',
        '',
      ].join('\n'),
    },
  ];
  assert.deepEqual([...releasedPackageKeys(releases)].sort(), ['@a/pkg@1.0.0', '@scope/d@4.0.0']);
  const exitedFence = [
    '- item',
    '',
    '  ```md',
    '  still open',
    '## @scope/pkg@1.0.0',
    '',
    'Historical note.',
    '',
  ].join('\n');
  assert.deepEqual(
    [...releasedPackageKeys([{ tag_name: 'release-3', draft: false, body: exitedFence }])],
    ['@scope/pkg@1.0.0'],
  );
});

test('pendingPackagesStillOpen drops versions already on a public aggregate', () => {
  const releases = [
    {
      tag_name: 'release-1',
      draft: false,
      body: '<!-- mesh-aggregate:@a/pkg@1.0.0 -->\n\n## @a/pkg@1.0.0\n\nNote.\n',
    },
  ];
  assert.deepEqual(
    pendingPackagesStillOpen(
      [
        { name: '@a/pkg', version: '1.0.0' },
        { name: '@b/pkg', version: '2.0.0' },
      ],
      releases,
    ),
    [{ name: '@b/pkg', version: '2.0.0' }],
  );
  const dir = mkdtempSync(join(tmpdir(), 'mesh-aggregate-notes-'));
  writeFileSync(join(dir, 'CHANGELOG.md'), '## 2.0.0\n\nNotes.\n');
  assert.equal(
    packageCanSupplyNotes({ name: '@b/pkg', version: '2.0.0' }, [
      { dir, packageJson: { name: '@b/pkg' } },
    ]),
    true,
  );
  assert.equal(
    packageCanSupplyNotes({ name: '@missing/pkg', version: '1.0.0' }, [
      { dir, packageJson: { name: '@b/pkg' } },
    ]),
    false,
  );
  assert.equal(aggregateRunMarker('12', '3'), '<!-- mesh-aggregate-run:12:3 -->');
  assert.equal(aggregateRunMarker('', '1'), '');
});

test('pending drafts keep unavailable versions and union lookup-failure records', () => {
  const releases = [
    {
      tag_name: 'mesh-pending-aggregate',
      draft: true,
      body: pendingAggregateMarker([
        { name: '@a/pkg', version: '1.0.0' },
        { name: '@b/pkg', version: '1.0.0' },
      ]),
    },
    {
      tag_name: 'mesh-pending-aggregate',
      draft: true,
      body: pendingAggregateMarker([{ name: '@c/pkg', version: '1.0.0' }]),
    },
  ];
  assert.equal(pendingAggregateDrafts(releases).length, 2);
  assert.deepEqual(pendingPackagesFromReleases(releases), [
    { name: '@a/pkg', version: '1.0.0' },
    { name: '@b/pkg', version: '1.0.0' },
    { name: '@c/pkg', version: '1.0.0' },
  ]);
  assert.deepEqual(
    retainedPendingPackages(
      [{ name: '@c/pkg', version: '1.0.0' }],
      [{ name: '@a/pkg', version: '1.0.0' }],
    ),
    [
      { name: '@c/pkg', version: '1.0.0' },
      { name: '@a/pkg', version: '1.0.0' },
    ],
  );
  const recorded = recoveryRecordBody([
    { name: '@b/pkg', version: '2.0.0' },
    { name: '@a/pkg', version: '1.0.0' },
  ]);
  assert.deepEqual(parseRecoveryRecord(recorded), [
    { name: '@b/pkg', version: '2.0.0' },
    { name: '@a/pkg', version: '1.0.0' },
  ]);
  assert.deepEqual(parseRecoveryRecord('not json'), []);
  const mixed = parseRecoveryRecordState(
    recoveryRecordBody([{ name: '@missing/pkg', version: '9.9.9' }], false, [
      { name: '@graphql-mesh/compose-cli', version: '2.0.0' },
    ]),
  );
  assert.deepEqual(mixed.packages, [{ name: '@missing/pkg', version: '9.9.9' }]);
  assert.deepEqual(mixed.confirmedPackages, [
    { name: '@graphql-mesh/compose-cli', version: '2.0.0' },
  ]);
});

/**
 * In-memory Git Data API used by recovery-ref tests.
 * @param {{ failMatchingRefs?: boolean, failMatchingRefsAfter?: number, failGitWrites?: boolean, failReleaseDelete?: boolean, releases?: 'fail' | object[] }} [options]
 */
function createRecoveryGitMock(options = {}) {
  /** @type {{ blobs: Map<string, string>, trees: Map<string, { path: string, sha: string }[]>, commits: Map<string, string>, refs: Map<string, string>, createdReleases: object[] }} */
  const store = {
    blobs: new Map(),
    trees: new Map(),
    commits: new Map(),
    refs: new Map(),
    createdReleases: [],
  };
  let nextId = 1;
  let matchingRefReads = 0;
  const json = (status, body) =>
    new Response(body == null ? '' : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  const refNameFromPath = path => {
    const match =
      /\/git\/refs\/(heads\/[^/?]+)$/.exec(path) || /\/git\/ref\/(heads\/[^/?]+)$/.exec(path);
    return match ? match[1] : null;
  };

  const fetchImpl = async (url, init = {}) => {
    const path = String(url);
    const method = init.method || 'GET';
    if (path.includes('/releases') && !path.includes('/git/')) {
      if (options.releases === 'fail' || options.releases == null) {
        if (method !== 'GET') return new Response('releases unavailable', { status: 503 });
        return new Response('releases unavailable', { status: 503 });
      }
      if (method === 'GET') {
        return json(200, options.releases);
      }
      if (method === 'POST') {
        const payload = JSON.parse(String(init.body || '{}'));
        const created = {
          id: nextId++,
          html_url: 'https://example.test/release',
          tag_name: payload.tag_name,
          body: payload.body,
          draft: Boolean(payload.draft),
        };
        store.createdReleases.push(created);
        options.releases.push(created);
        return json(201, created);
      }
      const releaseId = /\/releases\/(\d+)$/.exec(path);
      if (releaseId && method === 'PATCH') {
        const payload = JSON.parse(String(init.body || '{}'));
        const release = options.releases.find(item => item.id === Number(releaseId[1]));
        if (!release) return json(404, { message: 'Not Found' });
        Object.assign(release, payload);
        return json(200, release);
      }
      if (releaseId && method === 'DELETE') {
        if (options.failReleaseDelete) {
          return new Response('draft delete unavailable', { status: 503 });
        }
        const index = options.releases.findIndex(item => item.id === Number(releaseId[1]));
        if (index >= 0) options.releases.splice(index, 1);
        return new Response(null, { status: 204 });
      }
      return json(500, { message: `unexpected release ${method}` });
    }
    if (method === 'POST' && path.endsWith('/git/blobs')) {
      if (options.failGitWrites) {
        return new Response('git data unavailable', { status: 503 });
      }
      const payload = JSON.parse(String(init.body));
      const sha = `blob-${nextId++}`;
      store.blobs.set(sha, payload.content);
      return json(201, { sha });
    }
    if (method === 'POST' && path.endsWith('/git/trees')) {
      const payload = JSON.parse(String(init.body));
      const sha = `tree-${nextId++}`;
      store.trees.set(
        sha,
        payload.tree.map(entry => ({ path: entry.path, sha: entry.sha })),
      );
      return json(201, { sha });
    }
    if (method === 'POST' && path.endsWith('/git/commits')) {
      const payload = JSON.parse(String(init.body));
      const sha = `commit-${nextId++}`;
      store.commits.set(sha, payload.tree);
      return json(201, { sha });
    }
    if (method === 'GET' && path.includes('/git/matching-refs/heads/mesh-aggregate-recovery')) {
      matchingRefReads += 1;
      if (options.failMatchingRefs && matchingRefReads === 1) {
        return new Response('recovery ref unavailable', { status: 503 });
      }
      if (
        options.failMatchingRefsAfter != null &&
        matchingRefReads > options.failMatchingRefsAfter
      ) {
        return new Response('recovery ref unavailable', { status: 503 });
      }
      return json(
        200,
        [...store.refs.entries()].map(([name, sha]) => ({
          ref: `refs/${name}`,
          object: { sha },
        })),
      );
    }
    const namedRef = refNameFromPath(path);
    if (method === 'GET' && namedRef) {
      const sha = store.refs.get(namedRef);
      if (!sha) return json(404, { message: 'Not Found' });
      return json(200, { object: { sha } });
    }
    if (method === 'PATCH' && namedRef) {
      const payload = JSON.parse(String(init.body));
      store.refs.set(namedRef, payload.sha);
      return json(200, { ref: `refs/${namedRef}` });
    }
    if (method === 'DELETE' && namedRef) {
      store.refs.delete(namedRef);
      return new Response(null, { status: 204 });
    }
    if (method === 'POST' && path.endsWith('/git/refs')) {
      const payload = JSON.parse(String(init.body));
      const name = String(payload.ref || '').replace(/^refs\//, '');
      if (store.refs.has(name)) return json(422, { message: 'Reference already exists' });
      store.refs.set(name, payload.sha);
      return json(201, { ref: payload.ref });
    }
    const commitMatch = /\/git\/commits\/([^/?]+)$/.exec(path);
    if (method === 'GET' && commitMatch) {
      const tree = store.commits.get(commitMatch[1]);
      if (!tree) return json(404, { message: 'Not Found' });
      return json(200, { tree: { sha: tree } });
    }
    const treeMatch = /\/git\/trees\/([^/?]+)$/.exec(path);
    if (method === 'GET' && treeMatch) {
      const tree = store.trees.get(treeMatch[1]);
      if (!tree) return json(404, { message: 'Not Found' });
      return json(200, { tree });
    }
    const blobMatch = /\/git\/blobs\/([^/?]+)$/.exec(path);
    if (method === 'GET' && blobMatch) {
      const content = store.blobs.get(blobMatch[1]);
      if (content == null) return json(404, { message: 'Not Found' });
      return json(200, { encoding: 'utf-8', content });
    }
    return json(500, { message: `unexpected ${method} ${path}` });
  };

  return { store, fetchImpl };
}

test('recovery ref keeps a published batch when Releases lookup and draft creation fail', async () => {
  const originalFetch = globalThis.fetch;
  const { fetchImpl } = createRecoveryGitMock({ releases: 'fail' });
  globalThis.fetch = fetchImpl;

  try {
    const batch = [{ name: '@a/pkg', version: '1.0.0' }];
    await writeRecoveryRecord('ardatan', 'graphql-mesh', 'token', batch);
    await assert.rejects(
      () => listReleases('ardatan', 'graphql-mesh', 'token'),
      /GitHub list releases 503/,
    );
    const draft = await fetch('https://api.github.com/repos/ardatan/graphql-mesh/releases', {
      method: 'POST',
      body: JSON.stringify({ tag_name: 'mesh-pending-aggregate', draft: true }),
    });
    assert.equal(draft.status, 503);
    assert.deepEqual(await readRecoveryRecord('ardatan', 'graphql-mesh', 'token'), batch);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('main keeps an unread recovery batch when a later publish cannot read it', async () => {
  const originalFetch = globalThis.fetch;
  const previous = {
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GH_TOKEN: process.env.GH_TOKEN,
    PUBLISHED_PACKAGES: process.env.PUBLISHED_PACKAGES,
    GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
    GITHUB_RELEASE_TAG: process.env.GITHUB_RELEASE_TAG,
    GITHUB_RELEASE_NAME: process.env.GITHUB_RELEASE_NAME,
  };
  const releases = [];
  const { store, fetchImpl } = createRecoveryGitMock({ failMatchingRefs: true, releases });
  globalThis.fetch = fetchImpl;

  try {
    const batchA = [{ name: '@a/pkg', version: '1.0.0' }];
    await writeRecoveryRecord('ardatan', 'graphql-mesh', 'token', batchA);
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = JSON.stringify([
      { name: '@graphql-mesh/compose-cli', version: '2.0.0' },
    ]);
    process.env.GITHUB_RELEASE_TAG = 'release-1';
    process.env.GITHUB_RELEASE_NAME = 'Recovery test';
    await main();
    assert.equal(store.createdReleases.filter(release => !release.draft).length, 1);
    assert.deepEqual(await readRecoveryRecord('ardatan', 'graphql-mesh', 'token'), batchA);
    assert.ok([...store.refs.keys()].some(name => name === 'heads/mesh-aggregate-recovery'));
    assert.equal(
      [...store.refs.keys()].some(name => name.startsWith('heads/mesh-aggregate-recovery-')),
      false,
    );
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('main publishes when recovery-ref writes fail and pending drafts still work', async () => {
  const originalFetch = globalThis.fetch;
  const previous = {
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GH_TOKEN: process.env.GH_TOKEN,
    PUBLISHED_PACKAGES: process.env.PUBLISHED_PACKAGES,
    GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
    GITHUB_RELEASE_TAG: process.env.GITHUB_RELEASE_TAG,
    GITHUB_RELEASE_NAME: process.env.GITHUB_RELEASE_NAME,
  };
  const releases = [];
  const { store, fetchImpl } = createRecoveryGitMock({ failGitWrites: true, releases });
  globalThis.fetch = fetchImpl;

  try {
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = JSON.stringify([
      { name: '@graphql-mesh/compose-cli', version: '2.0.0' },
    ]);
    process.env.GITHUB_RELEASE_TAG = 'release-2';
    process.env.GITHUB_RELEASE_NAME = 'Recovery write failure';
    await main();
    assert.equal(store.createdReleases.filter(release => release.draft).length, 1);
    assert.equal(store.createdReleases.filter(release => !release.draft).length, 1);
    assert.equal(store.refs.size, 0);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('recovery cleanup leaves a matching branch that has no recovery record', async () => {
  const originalFetch = globalThis.fetch;
  const previous = {
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GH_TOKEN: process.env.GH_TOKEN,
    PUBLISHED_PACKAGES: process.env.PUBLISHED_PACKAGES,
    GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
  };
  const releases = [];
  const { store, fetchImpl } = createRecoveryGitMock({ releases });
  globalThis.fetch = fetchImpl;

  try {
    store.blobs.set('blob-foreign', 'not a recovery record');
    store.trees.set('tree-foreign', [{ path: 'README.md', sha: 'blob-foreign' }]);
    store.commits.set('commit-foreign', 'tree-foreign');
    store.refs.set('heads/mesh-aggregate-recovery-notes', 'commit-foreign');
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = '[]';
    await main();
    assert.equal(store.refs.get('heads/mesh-aggregate-recovery-notes'), 'commit-foreign');
    assert.equal(store.createdReleases.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('confirmed recovery record does not republish a withdrawn aggregate', async () => {
  const originalFetch = globalThis.fetch;
  const previous = {
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GH_TOKEN: process.env.GH_TOKEN,
    PUBLISHED_PACKAGES: process.env.PUBLISHED_PACKAGES,
    GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
    GITHUB_RELEASE_TAG: process.env.GITHUB_RELEASE_TAG,
    GITHUB_RELEASE_NAME: process.env.GITHUB_RELEASE_NAME,
  };
  const releases = [];
  const { store, fetchImpl } = createRecoveryGitMock({ releases });
  globalThis.fetch = fetchImpl;

  try {
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = JSON.stringify([
      { name: '@graphql-mesh/compose-cli', version: '2.0.0' },
    ]);
    process.env.GITHUB_RELEASE_TAG = 'release-3';
    process.env.GITHUB_RELEASE_NAME = 'Confirmed recovery';
    await main();
    assert.equal(releases.filter(release => !release.draft).length, 1);
    releases.length = 0;
    store.blobs.set(
      'blob-confirmed',
      recoveryRecordBody([{ name: '@graphql-mesh/compose-cli', version: '2.0.0' }], true),
    );
    store.trees.set('tree-confirmed', [{ path: 'pending-aggregate.json', sha: 'blob-confirmed' }]);
    store.commits.set('commit-confirmed', 'tree-confirmed');
    store.refs.set('heads/mesh-aggregate-recovery', 'commit-confirmed');
    process.env.PUBLISHED_PACKAGES = '[]';
    await main();
    assert.equal(releases.filter(release => !release.draft).length, 0);
    assert.equal(store.refs.has('heads/mesh-aggregate-recovery'), false);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('recovery cleanup leaves a matching branch whose record is invalid JSON', async () => {
  const originalFetch = globalThis.fetch;
  const previous = {
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GH_TOKEN: process.env.GH_TOKEN,
    PUBLISHED_PACKAGES: process.env.PUBLISHED_PACKAGES,
    GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
  };
  const releases = [];
  const { store, fetchImpl } = createRecoveryGitMock({ releases });
  globalThis.fetch = fetchImpl;

  try {
    store.blobs.set('blob-invalid', 'not json');
    store.trees.set('tree-invalid', [{ path: 'pending-aggregate.json', sha: 'blob-invalid' }]);
    store.commits.set('commit-invalid', 'tree-invalid');
    store.refs.set('heads/mesh-aggregate-recovery-notes', 'commit-invalid');
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = '[]';
    await main();
    assert.equal(store.refs.get('heads/mesh-aggregate-recovery-notes'), 'commit-invalid');
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('pending draft cleanup leaves an unrelated draft with the same tag', async () => {
  const originalFetch = globalThis.fetch;
  const previous = {
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GH_TOKEN: process.env.GH_TOKEN,
    PUBLISHED_PACKAGES: process.env.PUBLISHED_PACKAGES,
    GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
  };
  const releases = [
    {
      id: 42,
      tag_name: 'mesh-pending-aggregate',
      draft: true,
      body: 'Maintainer draft, not a recovery marker.\n',
      html_url: 'https://example.test/draft',
    },
  ];
  const { fetchImpl } = createRecoveryGitMock({ releases });
  globalThis.fetch = fetchImpl;

  try {
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = '[]';
    await main();
    assert.equal(releases.length, 1);
    assert.equal(releases[0].id, 42);
    assert.equal(releases[0].body, 'Maintainer draft, not a recovery marker.\n');
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('confirmed recovery record suppresses a leftover pending draft after withdrawal', async () => {
  const originalFetch = globalThis.fetch;
  const previous = {
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GH_TOKEN: process.env.GH_TOKEN,
    PUBLISHED_PACKAGES: process.env.PUBLISHED_PACKAGES,
    GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
  };
  const releases = [
    {
      id: 7,
      tag_name: 'mesh-pending-aggregate',
      draft: true,
      body: `${pendingAggregateMarker([{ name: '@graphql-mesh/compose-cli', version: '2.0.0' }])}\n`,
      html_url: 'https://example.test/pending',
    },
  ];
  const { store, fetchImpl } = createRecoveryGitMock({ releases });
  globalThis.fetch = fetchImpl;

  try {
    store.blobs.set(
      'blob-confirmed',
      recoveryRecordBody([{ name: '@graphql-mesh/compose-cli', version: '2.0.0' }], true),
    );
    store.trees.set('tree-confirmed', [{ path: 'pending-aggregate.json', sha: 'blob-confirmed' }]);
    store.commits.set('commit-confirmed', 'tree-confirmed');
    store.refs.set('heads/mesh-aggregate-recovery', 'commit-confirmed');
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = '[]';
    await main();
    assert.equal(releases.filter(release => !release.draft).length, 0);
    assert.equal(store.refs.has('heads/mesh-aggregate-recovery'), false);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

function seedRecoveryRecord(store, refName, sha, body) {
  store.blobs.set(`blob-${sha}`, body);
  store.trees.set(`tree-${sha}`, [{ path: 'pending-aggregate.json', sha: `blob-${sha}` }]);
  store.commits.set(sha, `tree-${sha}`);
  store.refs.set(refName, sha);
}

test('skipped version stays pending after confirmation sync fails', async () => {
  const originalFetch = globalThis.fetch;
  const previous = {
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GH_TOKEN: process.env.GH_TOKEN,
    PUBLISHED_PACKAGES: process.env.PUBLISHED_PACKAGES,
    GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
    GITHUB_RELEASE_TAG: process.env.GITHUB_RELEASE_TAG,
    GITHUB_RELEASE_NAME: process.env.GITHUB_RELEASE_NAME,
  };
  const releases = [];
  const options = { releases, failMatchingRefsAfter: 1 };
  const { fetchImpl } = createRecoveryGitMock(options);
  globalThis.fetch = fetchImpl;
  const published = { name: '@graphql-mesh/compose-cli', version: '2.0.0' };
  const skipped = { name: '@mesh-test/missing-notes', version: '9.9.9' };

  try {
    await writeRecoveryRecord('ardatan', 'graphql-mesh', 'token', [published, skipped]);
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = '[]';
    process.env.GITHUB_RELEASE_TAG = 'release-4';
    process.env.GITHUB_RELEASE_NAME = 'Skipped recovery';
    await assert.rejects(() => main(), /recovery ref unavailable|GitHub .* 503/);
    assert.equal(releases.filter(release => !release.draft).length, 1);
    options.failMatchingRefsAfter = undefined;
    await main();
    const pending = releases.find(
      release => release.draft && release.tag_name === 'mesh-pending-aggregate',
    );
    assert.deepEqual(parsePendingAggregateMarker(pending?.body), [skipped]);
    assert.deepEqual(await readRecoveryRecord('ardatan', 'graphql-mesh', 'token'), [skipped]);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('no-op cleanup keeps a confirmed recovery ref when draft deletion fails', async () => {
  const originalFetch = globalThis.fetch;
  const previous = {
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GH_TOKEN: process.env.GH_TOKEN,
    PUBLISHED_PACKAGES: process.env.PUBLISHED_PACKAGES,
    GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
  };
  const releases = [
    {
      id: 9,
      tag_name: 'mesh-pending-aggregate',
      draft: true,
      body: `${pendingAggregateMarker([{ name: '@graphql-mesh/compose-cli', version: '2.0.0' }])}\n`,
      html_url: 'https://example.test/pending',
    },
  ];
  const options = { releases, failReleaseDelete: true };
  const { store, fetchImpl } = createRecoveryGitMock(options);
  globalThis.fetch = fetchImpl;

  try {
    seedRecoveryRecord(
      store,
      'heads/mesh-aggregate-recovery',
      'commit-confirmed',
      recoveryRecordBody([{ name: '@graphql-mesh/compose-cli', version: '2.0.0' }], true),
    );
    process.env.GITHUB_TOKEN = 'token';
    process.env.GITHUB_REPOSITORY = 'ardatan/graphql-mesh';
    process.env.PUBLISHED_PACKAGES = '[]';
    await assert.rejects(() => main(), /delete pending Release 503/);
    assert.equal(store.refs.get('heads/mesh-aggregate-recovery'), 'commit-confirmed');
    assert.equal(releases.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('recovery write does not replace a recovery ref that already moved', async () => {
  const originalFetch = globalThis.fetch;
  const { store, fetchImpl } = createRecoveryGitMock({ releases: [] });
  globalThis.fetch = fetchImpl;

  try {
    const batchA = [{ name: '@a/pkg', version: '1.0.0' }];
    const batchB = [{ name: '@b/pkg', version: '2.0.0' }];
    const batchC = [{ name: '@c/pkg', version: '3.0.0' }];
    await writeRecoveryRecord('ardatan', 'graphql-mesh', 'token', batchA);
    seedRecoveryRecord(
      store,
      'heads/mesh-aggregate-recovery',
      'commit-concurrent',
      recoveryRecordBody(batchC),
    );
    await writeRecoveryRecord('ardatan', 'graphql-mesh', 'token', batchB);
    assert.equal(store.refs.get('heads/mesh-aggregate-recovery'), 'commit-concurrent');
    assert.deepEqual(
      (await readRecoveryRecord('ardatan', 'graphql-mesh', 'token'))
        .map(pkg => `${pkg.name}@${pkg.version}`)
        .sort(),
      ['@b/pkg@2.0.0', '@c/pkg@3.0.0'],
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('publishedPackagesMarker is stable regardless of input order', () => {
  assert.equal(
    publishedPackagesMarker([
      { name: '@b/pkg', version: '2.0.0' },
      { name: '@a/pkg', version: '1.0.0' },
    ]),
    publishedPackagesMarker([
      { name: '@a/pkg', version: '1.0.0' },
      { name: '@b/pkg', version: '2.0.0' },
    ]),
  );
  assert.match(
    publishedPackagesMarker([{ name: '@a/pkg', version: '1.0.0' }]),
    /<!-- mesh-aggregate:@a\/pkg@1\.0\.0 -->/,
  );
});
