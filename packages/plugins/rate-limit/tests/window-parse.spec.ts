import { createRateLimiter } from '../src/bucket.js';

// parseWindowMs is module-private; exercise it through the Redis consume path by
// stubbing evaluate and reading the windowMs argument.

describe('Mesh window parsing (parse-duration)', () => {
  it.each([
    ['1d', 86_400_000],
    ['2 days', 172_800_000],
    ['30 seconds', 30_000],
    ['5000ms', 5_000],
    ['1m', 60_000],
    ['1d 2h', 86_400_000 + 7_200_000],
    ['1 hour 30 minutes', 5_400_000],
    ['1h20m', 4_800_000],
    ['1:30:00', 5_400_000],
    ['P1D', 86_400_000],
  ])('parses %j as %d ms', async (window, expectedMs) => {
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

  it('falls back to 60s for empty / unparseable / non-positive windows', async () => {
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
    for (const window of ['', 'not-a-duration', '-1h', undefined]) {
      await check(
        'Query.foo',
        { args: {}, context: 'viewer' },
        {
          max: 1,
          window: window as string | undefined,
        },
      );
    }
    expect(windows).toEqual([60_000, 60_000, 60_000, 60_000]);
  });
});
