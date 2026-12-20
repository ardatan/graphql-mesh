import assert from 'node:assert/strict';
import test from 'node:test';
import { getChangelogEntry, isChangelogVersionHeading } from './aggregate-changelog.mjs';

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
