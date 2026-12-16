import { parse } from 'graphql';
import { hasNoFiles, markNoFiles } from '../src/index.js';

describe('markNoFiles', () => {
  it('registers the request object, not a spread copy', () => {
    const request = { document: parse('{ a }') };
    expect(hasNoFiles(request)).toBe(false);
    expect(markNoFiles(request)).toBe(request);
    expect(hasNoFiles(request)).toBe(true);
    // a new object is a different request; WeakSet does not follow spreads
    expect(hasNoFiles({ ...request })).toBe(false);
  });
});
