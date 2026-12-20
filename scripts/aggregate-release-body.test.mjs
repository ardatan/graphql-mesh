import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clipReleaseBody,
  closeOpenFence,
  GITHUB_RELEASE_BODY_LIMIT,
  GITHUB_RELEASE_BODY_SOFT_LIMIT,
  isPublisherAggregateRelease,
  pendingAggregateMarker,
  publishedPackagesMarker,
  RELEASE_BODY_TRUNCATION_NOTICE,
  resolveReleaseTag,
} from './aggregate-release-body.mjs';

test('resolveReleaseTag requires release-<digits> overrides', () => {
  assert.equal(resolveReleaseTag(undefined, 42), 'release-42');
  assert.equal(resolveReleaseTag('release-99'), 'release-99');
  assert.throws(() => resolveReleaseTag('custom'), /release-<digits>/);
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

test('closeOpenFence keeps tab padding when the list content column falls inside a tab', () => {
  const content = ['-\t  ```js', '\tconst x = 1;'].join('\n');
  assert.equal(closeOpenFence(content), content);
});

test('closeOpenFence does not reopen a fence that started on the list marker line', () => {
  const content = ['- ```js', '  const x = 1;', '  ```'].join('\n');
  assert.equal(closeOpenFence(content), content);
});

test('closeOpenFence closes a fence left open at the end of a changelog entry', () => {
  assert.equal(closeOpenFence('note\n\n```js\nconst x = 1;'), 'note\n\n```js\nconst x = 1;\n```');
  assert.equal(
    closeOpenFence('note\n\n```js\nconst x = 1;\n```'),
    'note\n\n```js\nconst x = 1;\n```',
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
