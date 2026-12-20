import assert from 'node:assert/strict';
import test from 'node:test';
import { getChangelogEntry, parseFenceLine } from './aggregate-changelog.mjs';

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

test('getChangelogEntry treats list padding wider than four columns as code indent', () => {
  const md = [
    '## 2.0.0',
    '',
    '-     code',
    '',
    '  ```md',
    '  example',
    '',
    '## 1.0.0',
    '',
    'Older notes.',
    '',
  ].join('\n');
  const entry = getChangelogEntry(md, '2.0.0');
  assert.ok(entry);
  assert.match(entry.content, /code/);
  assert.doesNotMatch(entry.content, /Older notes/);
  assert.doesNotMatch(entry.content, /## 1\.0\.0/);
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
