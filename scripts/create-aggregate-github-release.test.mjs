import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clipReleaseBody,
  getChangelogEntry,
  GITHUB_RELEASE_BODY_LIMIT,
  GITHUB_RELEASE_BODY_SOFT_LIMIT,
  isPublisherAggregateRelease,
  parseFenceLine,
  publishedPackagesMarker,
  RELEASE_BODY_TRUNCATION_NOTICE,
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
  assert.deepEqual(parseFenceLine('```md'), { char: '`', len: 3, infoEmpty: false });
  assert.deepEqual(parseFenceLine('```'), { char: '`', len: 3, infoEmpty: true });
  assert.deepEqual(parseFenceLine('~~~~'), { char: '~', len: 4, infoEmpty: true });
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
