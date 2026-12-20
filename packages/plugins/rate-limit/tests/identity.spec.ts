import { resolveBucketIdentity } from '../src/identity.js';

describe('resolveBucketIdentity', () => {
  it('uses identifier template and clears identityArgs', () => {
    expect(
      resolveBucketIdentity(
        { identifier: '{$args.id}', identityArgs: ['id'], max: 1 },
        {},
        { id: 'a' },
        { args: { id: 'a' } },
      ),
    ).toEqual({ identifier: 'a', identityArgs: [] });
  });

  it('uses identifyFn and clears identityArgs', () => {
    expect(
      resolveBucketIdentity(
        {
          identifyFn: (_ctx, args) => `fn:${args.id}`,
          identityArgs: ['id'],
          max: 1,
        },
        { headers: { host: 'ignored' } },
        { id: 'b' },
        {},
      ),
    ).toEqual({ identifier: 'fn:b', identityArgs: [] });
  });

  it('falls back to defaultIdentify with identityArgs', () => {
    expect(
      resolveBucketIdentity(
        { identityArgs: ['id'], max: 1 },
        { headers: { authorization: 'tok' } },
        { id: 'c' },
        {},
      ),
    ).toEqual({ identifier: 'tok', identityArgs: ['id'] });
  });
});
