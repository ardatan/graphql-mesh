import type { KeyValueCache } from '@graphql-mesh/types';
import { handleMaybePromise, isPromise, type MaybePromise } from '@whatwg-node/promise-helpers';

// Starts with `$` (illegal in GraphQL type names) so tag keys never collide with
// legacy entity keys of the form `${typename}.${id}`.
const CACHE_TAG_ENTRY_PREFIX = '$tag.';

/**
 * Lossless encoding for arbitrary JavaScript strings (including lone UTF-16 surrogates
 * and colons) into a safe cache-key segment without throwing URIError.
 */
function encodeCacheTagKey(tag: string): string {
  let out = '';
  for (let i = 0; i < tag.length; i++) {
    const code = tag.charCodeAt(i);
    if (
      (code >= 0x30 && code <= 0x39) ||
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a) ||
      code === 0x2d ||
      code === 0x2e ||
      code === 0x5f ||
      code === 0x7e
    ) {
      out += tag[i];
    } else if (code <= 0xff) {
      out += `%${code.toString(16).toUpperCase().padStart(2, '0')}`;
    } else {
      out += `%u${code.toString(16).toUpperCase().padStart(4, '0')}`;
    }
  }
  return out;
}

export function getCacheTagEntryId(tag: string): string {
  return `${CACHE_TAG_ENTRY_PREFIX}${encodeCacheTagKey(tag)}`;
}

function cleanupResponseIndexEntries(
  meshCache: KeyValueCache,
  responseId: string,
  matchedForwardKeys: Set<string>,
): MaybePromise<void> {
  const reversePrefix = `response-cache:${responseId}:`;
  return handleMaybePromise(
    () => meshCache.getKeysByPrefix(reversePrefix),
    reverseKeys => {
      const keysToDelete = new Set<string>(matchedForwardKeys);
      for (const reverseKey of reverseKeys) {
        keysToDelete.add(reverseKey);
        const entryId = reverseKey.slice(reversePrefix.length);
        if (entryId) {
          keysToDelete.add(`response-cache:${entryId}:${responseId}`);
        }
      }
      const subJobs: PromiseLike<unknown>[] = [];
      for (const key of keysToDelete) {
        const delJob = meshCache.delete(key);
        if (isPromise(delJob)) {
          subJobs.push(delJob);
        }
      }
      if (subJobs.length === 0) {
        return undefined;
      }
      if (subJobs.length === 1) {
        return subJobs[0].then(() => undefined);
      }
      return Promise.all(subJobs).then(() => undefined);
    },
  );
}

/**
 * Invalidate every cached response associated with any of the given non-empty `@cacheTag` values.
 *
 * Empty tags are ignored (matching write-time indexing). Deletes each cached response payload
 * before removing its forward and reverse index entries so a failed payload deletion leaves
 * the forward index intact for a subsequent retry.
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

  // Phase 1: discover response IDs without deleting forward keys yet.
  const forwardKeysByResponseId = new Map<string, Set<string>>();
  const tagLookupJobs: PromiseLike<unknown>[] = [];

  for (const tag of uniqueTags) {
    const prefix = `response-cache:${getCacheTagEntryId(tag)}:`;
    const job = handleMaybePromise(
      () => meshCache.getKeysByPrefix(prefix),
      keys => {
        for (const key of keys) {
          const responseId = key.slice(prefix.length);
          if (!responseId) {
            continue;
          }
          let forwardKeys = forwardKeysByResponseId.get(responseId);
          if (!forwardKeys) {
            forwardKeys = new Set();
            forwardKeysByResponseId.set(responseId, forwardKeys);
          }
          forwardKeys.add(key);
        }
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

  // Phase 2: delete each response payload first, then remove its index entries.
  return handleMaybePromise(
    () => waitTagLookups,
    () => {
      if (forwardKeysByResponseId.size === 0) {
        return undefined;
      }
      const asyncJobs: Promise<void>[] = [];
      let syncError: unknown;
      let hasSyncError = false;

      for (const [responseId, matchedForwardKeys] of forwardKeysByResponseId) {
        try {
          const deleteJob = handleMaybePromise(
            () => meshCache.delete(`response-cache:${responseId}`),
            () => cleanupResponseIndexEntries(meshCache, responseId, matchedForwardKeys),
          );
          if (isPromise(deleteJob)) {
            asyncJobs.push(Promise.resolve(deleteJob));
          }
        } catch (err) {
          if (!hasSyncError) {
            hasSyncError = true;
            syncError = err;
          }
        }
      }

      if (asyncJobs.length === 0) {
        if (hasSyncError) {
          throw syncError;
        }
        return undefined;
      }

      return Promise.allSettled(asyncJobs).then(results => {
        if (hasSyncError) {
          throw syncError;
        }
        for (const res of results) {
          if (res.status === 'rejected') {
            throw res.reason;
          }
        }
      });
    },
  );
}
