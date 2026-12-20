import { getFieldIdentity, parseWindowMs } from '../src/bucket-identity.js';

describe('getFieldIdentity path lookup', () => {
  it('resolves numeric and quoted bracket paths like envelop lodash get', () => {
    expect(
      getFieldIdentity('Query.bulk', ['items[0].id'], {
        items: [{ id: 'a' }, { id: 'b' }],
      }),
    ).toBe('Query.bulk:a');
    expect(
      getFieldIdentity('Query.bulk', ['input["id"]'], {
        input: { id: 'a' },
      }),
    ).toBe('Query.bulk:a');
    expect(
      getFieldIdentity('Query.bulk', ["input['id']"], {
        input: { id: 'b' },
      }),
    ).toBe('Query.bulk:b');
  });
});

describe('Mesh window parsing (parse-duration)', () => {
  it.each([
    ['1d', 86_400_000],
    ['2 days', 172_800_000],
    ['30 seconds', 30_000],
    ['5000ms', 5_000],
    ['120000msec', 120_000],
    ['1m', 60_000],
    ['1d 2h', 86_400_000 + 7_200_000],
    ['1 hour 30 minutes', 5_400_000],
    ['1h20m', 4_800_000],
    ['1:30:00', 5_400_000],
    ['P1D', 86_400_000],
    ['P1DT2H', 86_400_000 + 7_200_000],
    ['PT1H', 3_600_000],
    ['PT1M', 60_000],
    ['P1M', 30 * 86_400_000],
    ['P0.5M', 15 * 86_400_000],
    ['P1W', 7 * 86_400_000],
    ['1s 0.5ms', 1001],
  ])('parses %j as %d ms', (window, expectedMs) => {
    expect(parseWindowMs(window)).toBe(expectedMs);
  });

  it('falls back to 60s for empty / unparseable / non-positive windows', () => {
    expect(parseWindowMs('')).toBe(60_000);
    expect(parseWindowMs('not-a-duration')).toBe(60_000);
    expect(parseWindowMs('-1h')).toBe(60_000);
    expect(parseWindowMs(undefined)).toBe(60_000);
    // Invalid ISO must not fall through to parse-duration (P0.5X → minutes).
    expect(parseWindowMs('P0.5X')).toBe(60_000);
    // Empty time section after T is invalid (`P1D` / `P1DT2H` still parse).
    expect(parseWindowMs('P1DT')).toBe(60_000);
    // Durations above MAX_SAFE_INTEGER (Redis/JS) fall back — keep P1D valid.
    expect(parseWindowMs('P1000000000Y')).toBe(60_000);
    expect(parseWindowMs('P1D')).toBe(86_400_000);
  });
});
