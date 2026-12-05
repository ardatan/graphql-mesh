import { getCacheTagEntryId } from '../../src/cache-tag/storage';
import { writeResponseCacheEntry } from '../../src/cache-tag/write';
import { invalidateResponseCacheByTags } from '../../src/index';
import { createMemoryCacheWithSets } from '../helpers/memory-cache';

describe('Federation @cacheTag Redis SET forward indexing', () => {
  it('dual-writes forward set members and invalidates via set membership', async () => {
    const cache = createMemoryCacheWithSets();
    await writeResponseCacheEntry({
      meshCache: cache,
      responseId: 'set-resp',
      data: { data: { ok: true } },
      entities: [],
      ttl: 60_000,
      pendingTagsByCacheKey: new Map([['set-resp', new Set(['blue'])]]),
    });

    const entryId = getCacheTagEntryId('blue');
    const setKey = `response-cache:set:fwd:${entryId}`;
    const members = await cache.getSetMembers(setKey);
    expect(members).toHaveLength(1);
    expect(members[0].startsWith('set-resp::')).toBe(true);
    expect(await cache.getKeysByPrefix(`response-cache:fwd:${entryId}:`)).toHaveLength(1);
    expect(await cache.get('response-cache:set-resp')).toBeTruthy();

    await invalidateResponseCacheByTags(cache, ['blue']);
    expect(await cache.get('response-cache:set-resp')).toBeUndefined();
    expect(await cache.getSetMembers(setKey)).toEqual([]);
    expect(await cache.getKeysByPrefix(`response-cache:fwd:${entryId}:`)).toEqual([]);
  });

  it('keeps set members when payload write rejects after storing the payload', async () => {
    const cache = createMemoryCacheWithSets();
    let failPayload = true;
    const flaky = {
      ...cache,
      set(key: string, value: unknown, options?: any) {
        if (failPayload && key === 'response-cache:kept-set') {
          failPayload = false;
          cache.set(key, value, options);
          return Promise.reject(new Error('payload write rejected'));
        }
        return cache.set(key, value, options);
      },
    };

    await expect(
      writeResponseCacheEntry({
        meshCache: flaky as any,
        responseId: 'kept-set',
        data: { data: { ok: true } },
        entities: [],
        ttl: 60_000,
        pendingTagsByCacheKey: new Map([['kept-set', new Set(['kept'])]]),
      }),
    ).rejects.toThrow('payload write rejected');

    const entryId = getCacheTagEntryId('kept');
    expect(await cache.getSetMembers(`response-cache:set:fwd:${entryId}`)).toHaveLength(1);
    await invalidateResponseCacheByTags(flaky as any, ['kept']);
    expect(await cache.get('response-cache:kept-set')).toBeUndefined();
  });
});
