import { joinConnectorUrl } from '../src/directives/joinConnectorUrl.js';

describe('joinConnectorUrl', () => {
  it('preserves literal ampersands in the path under a base URL', () => {
    expect(joinConnectorUrl('https://example.com', '/a&b')).toBe('https://example.com/a&b');
  });

  it.each([
    ['/users:lookup', 'users:lookup'],
    ['users:lookup', 'users:lookup'],
    ['/pets/1', 'pets/1'],
    ['pets/1', 'pets/1'],
    ['/a&b', 'a&b'],
  ])('keeps %s relative without a base URL', (path, expected) => {
    expect(joinConnectorUrl('', path)).toBe(expected);
  });
});
