import type { KeyValueCache } from '@graphql-mesh/types';
import { handleMaybePromise, isPromise, type MaybePromise } from '@whatwg-node/promise-helpers';

const CACHE_TAG_ENTRY_PREFIX = 'tag.';

export function getCacheTagEntryId(tag: string): string {
  return `${CACHE_TAG_ENTRY_PREFIX}${encodeURIComponent(tag)}`;
}

/**
 * Invalidate every cached response associated with any of the given `@cacheTag` values.
 *
 * Cleans up the response entries together with their forward and reverse index keys
 * in the underlying `KeyValueCache`.
 */
export function invalidateResponseCacheByTags(
  meshCache: KeyValueCache,
  tags: Iterable<string>,
): MaybePromise<void> {
  const uniqueTags = new Set<string>();
  for (const tag of tags) {
    if (typeof tag === 'string' && tag.length > 0) {
      uniqueTags.add(tag);
    }
  }
  if (uniqueTags.size === 0) {
    return undefined;
  }

  const responseIdsToDelete = new Set<string>();
  const tagLookupJobs: PromiseLike<unknown>[] = [];

  for (const tag of uniqueTags) {
    const prefix = `response-cache:${getCacheTagEntryId(tag)}:`;
    const job = handleMaybePromise(
      () => meshCache.getKeysByPrefix(prefix),
      keys => {
        const deleteJobs: PromiseLike<unknown>[] = [];
        for (const key of keys) {
          const responseId = key.slice(prefix.length);
          if (responseId) {
            responseIdsToDelete.add(responseId);
          }
          const delJob = meshCache.delete(key);
          if (isPromise(delJob)) {
            deleteJobs.push(delJob);
          }
        }
        if (deleteJobs.length === 0) {
          return undefined;
        }
        if (deleteJobs.length === 1) {
          return deleteJobs[0];
        }
        return Promise.all(deleteJobs);
      },
    );
    if (isPromise(job)) {
      tagLookupJobs.push(job);
    }
  }

  const waitTagLookups =
    tagLookupJobs.length === 0
      ? undefined
      : tagLookupJobs.length === 1
        ? tagLookupJobs[0]
        : Promise.all(tagLookupJobs);

  return handleMaybePromise(
    () => waitTagLookups,
    () => {
      if (responseIdsToDelete.size === 0) {
        return undefined;
      }
      const cleanupJobs: PromiseLike<unknown>[] = [];
      for (const responseId of responseIdsToDelete) {
        const delResponseJob = meshCache.delete(`response-cache:${responseId}`);
        if (isPromise(delResponseJob)) {
          cleanupJobs.push(delResponseJob);
        }
        const reversePrefix = `response-cache:${responseId}:`;
        const reverseJob = handleMaybePromise(
          () => meshCache.getKeysByPrefix(reversePrefix),
          reverseKeys => {
            const subJobs: PromiseLike<unknown>[] = [];
            for (const reverseKey of reverseKeys) {
              const entryId = reverseKey.slice(reversePrefix.length);
              const delRev = meshCache.delete(reverseKey);
              if (isPromise(delRev)) {
                subJobs.push(delRev);
              }
              if (entryId) {
                const delFwd = meshCache.delete(`response-cache:${entryId}:${responseId}`);
                if (isPromise(delFwd)) {
                  subJobs.push(delFwd);
                }
              }
            }
            if (subJobs.length === 0) {
              return undefined;
            }
            if (subJobs.length === 1) {
              return subJobs[0];
            }
            return Promise.all(subJobs);
          },
        );
        if (isPromise(reverseJob)) {
          cleanupJobs.push(reverseJob);
        }
      }
      if (cleanupJobs.length === 0) {
        return undefined;
      }
      if (cleanupJobs.length === 1) {
        return cleanupJobs[0].then(() => undefined);
      }
      return Promise.all(cleanupJobs).then(() => undefined);
    },
  );
}
