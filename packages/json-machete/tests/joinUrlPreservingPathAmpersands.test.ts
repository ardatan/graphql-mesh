import { joinUrlPreservingPathAmpersands } from '../src/joinUrlPreservingPathAmpersands.js';

describe('joinUrlPreservingPathAmpersands', () => {
  it('preserves literal ampersands in path segments', () => {
    expect(joinUrlPreservingPathAmpersands('https://example.com', '/a&b')).toBe(
      'https://example.com/a&b',
    );
    expect(joinUrlPreservingPathAmpersands('https://example.com/a&b', '$metadata')).toBe(
      'https://example.com/a&b/$metadata',
    );
  });

  it('leaves the query string and the hash untouched', () => {
    expect(joinUrlPreservingPathAmpersands('https://example.com', '/a&b?x=1&y=2')).toBe(
      'https://example.com/a&b?x=1&y=2',
    );
    expect(joinUrlPreservingPathAmpersands('https://example.com', '/a&b#c&d')).toBe(
      'https://example.com/a&b#c&d',
    );
  });

  it('behaves like url-join when there is no ampersand', () => {
    expect(joinUrlPreservingPathAmpersands('https://example.com/', '/a/', 'b')).toBe(
      'https://example.com/a/b',
    );
    expect(joinUrlPreservingPathAmpersands('https://example.com', '?x=1&y=2')).toBe(
      'https://example.com?x=1&y=2',
    );
  });

  it('does not rewrite input characters that equal the masking marker', () => {
    expect(joinUrlPreservingPathAmpersands('https://example.com', '/a\uE000b&c')).toBe(
      'https://example.com/a\uE000b&c',
    );
    expect(joinUrlPreservingPathAmpersands('https://example.com/\uE000', '/a&b\uE001')).toBe(
      'https://example.com/\uE000/a&b\uE001',
    );
  });
});
