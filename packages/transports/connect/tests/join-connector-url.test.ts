import { joinConnectorUrl } from '../src/directives/connect.js';

describe('joinConnectorUrl', () => {
  it('preserves literal ampersands in path segments', () => {
    expect(joinConnectorUrl('https://example.com', '/a&b')).toBe('https://example.com/a&b');
  });

  it('keeps query separators intact', () => {
    expect(joinConnectorUrl('https://example.com', '/a&b?x=1&y=2')).toBe(
      'https://example.com/a&b?x=1&y=2',
    );
  });

  it('does not rewrite input characters that equal the masking marker', () => {
    expect(joinConnectorUrl('https://example.com', '/a\uE000b&c')).toBe(
      'https://example.com/a\uE000b&c',
    );
    expect(joinConnectorUrl('https://example.com/\uE000', '/a&b\uE001')).toBe(
      'https://example.com/\uE000/a&b\uE001',
    );
  });
});
