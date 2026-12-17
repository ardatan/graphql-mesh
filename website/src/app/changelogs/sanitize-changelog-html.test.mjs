import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeChangelogHtml } from './sanitize-changelog-html.mjs';

test('sanitizeChangelogHtml strips scripts, handlers, and dangerous URLs', () => {
  const dirty = [
    '<p>ok</p>',
    '<script>alert(1)</script>',
    '<a href="javascript:alert(1)" onclick="evil()">x</a>',
    '<a href=javascript:alert(1)>unquoted</a>',
    '<a href="jav&#x61;script:alert(1)">entity</a>',
    '<img src="x" onerror="alert(1)">',
    '<iframe src="https://evil.example"></iframe>',
    '<style>body{}</style>',
  ].join('');
  const clean = sanitizeChangelogHtml(dirty);
  assert.match(clean, /<p>ok<\/p>/);
  assert.doesNotMatch(clean, /<script/i);
  assert.doesNotMatch(clean, /onclick/i);
  assert.doesNotMatch(clean, /onerror/i);
  assert.doesNotMatch(clean, /javascript/i);
  assert.doesNotMatch(clean, /<iframe/i);
  assert.doesNotMatch(clean, /<style/i);
  assert.doesNotMatch(clean, /<img/i);
});

test('sanitizeChangelogHtml keeps safe links and formatting', () => {
  const clean = sanitizeChangelogHtml(
    '<p><strong>fix</strong> <a href="https://example.com/path">doc</a></p>',
  );
  assert.match(clean, /<strong>fix<\/strong>/);
  assert.match(clean, /href="https:\/\/example\.com\/path"/);
});
