import { createRateLimiter } from '../src/bucket.js';

// parseWindowMs is module-private; exercise it through the Redis consume path by
// stubbing evaluate and reading the windowMs argument.

describe('Redis path window parsing', () => {
  it.each([
    ['1d', 86_400_000],
    ['2 days', 172_800_000],
    ['30 seconds', 30_000],
    ['5000ms', 5_000],
    ['1m', 60_000],
  ])('parses %j as %d ms (envelop ms parity)', async (window, expectedMs) => {
    const windows: number[] = [];
    const cache = {
      async get() {
        return undefined;
      },
      async set() {},
      async delete() {
        return true;
      },
      async getKeysByPrefix() {
        return [];
      },
      async evaluate(_script: string, _keys: string[], args: Array<string | number> = []) {
        windows.push(Number(args[1]));
        return 1;
      },
    };
    const check = createRateLimiter(cache);
    await check('Query.foo', { args: {}, context: 'viewer' }, { max: 1, window: window as string });
    expect(windows).toEqual([expectedMs]);
  });
});
