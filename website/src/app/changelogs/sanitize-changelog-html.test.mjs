import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeChangelogHtml } from './sanitize-changelog-html.mjs';

test('sanitizeChangelogHtml strips scripts, handlers, and javascript URLs', () => {
  const dirty = [
    '<p>ok</p>',
    '<script>alert(1)</script>',
    '<a href="javascript:alert(1)" onclick="evil()">x</a>',
    '<img src="x" onerror="alert(1)">',
    '<iframe src="https://evil.example"></iframe>',
  ].join('');
  const clean = sanitizeChangelogHtml(dirty);
  assert.match(clean, /<p>ok<\/p>/);
  assert.doesNotMatch(clean, /<script/i);
  assert.doesNotMatch(clean, /onclick/i);
  assert.doesNotMatch(clean, /onerror/i);
  assert.doesNotMatch(clean, /javascript:/i);
  assert.doesNotMatch(clean, /<iframe/i);
});
