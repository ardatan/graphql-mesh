import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clipReleaseBody,
  getChangelogEntry,
  GITHUB_RELEASE_BODY_LIMIT,
  GITHUB_RELEASE_BODY_SOFT_LIMIT,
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
});
