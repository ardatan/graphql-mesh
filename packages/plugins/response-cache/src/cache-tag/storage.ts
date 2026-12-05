import type { KeyValueCache } from '@graphql-mesh/types';
import { handleMaybePromise, isPromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import {
  buildResponseForwardIndexKey,
  parseForwardIndexKey,
  parseReverseIndexKey,
} from './index-keys.js';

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

/**
 * Value marker kept for compatibility with readers that inspect index entry bodies.
 * Ownership for cleanup is primarily encoded in the index key name (`::owner`).
 */
export function createResponseIndexEntry(owner: string): { o: string } {
  return { o: owner };
}

function settleJobs(subJobs: PromiseLike<unknown>[]): MaybePromise<void> {
  if (subJobs.length === 0) {
    return undefined;
  }
  if (subJobs.length === 1) {
    return Promise.resolve(subJobs[0]).then(() => undefined);
  }
  return Promise.all(subJobs).then(() => undefined);
}

function deleteExactKeys(meshCache: KeyValueCache, keys: Iterable<string>): MaybePromise<void> {
  const subJobs: PromiseLike<unknown>[] = [];
  for (const key of keys) {
    const job = meshCache.delete(key);
    if (isPromise(job)) {
      subJobs.push(job);
    }
  }
  return settleJobs(subJobs);
}

/**
 * Removes index keys for one response. Generation-specific keys discovered in phase 1
 * are deleted by exact name (no get-then-delete). Reverse-prefix keys are removed only
 * when they carry a phase-1 owner (or are legacy keys without an owner segment).
 */
function cleanupResponseIndexEntries(
  meshCache: KeyValueCache,
  responseId: string,
  matchedForwardKeys: Set<string>,
  owners: Set<string>,
): MaybePromise<void> {
  const reversePrefix = `response-cache:${responseId}:`;
  return handleMaybePromise(
    () => meshCache.getKeysByPrefix(reversePrefix),
    reverseKeys => {
      const keysToDelete = new Set<string>(matchedForwardKeys);
      for (const reverseKey of reverseKeys) {
        const parsed = parseReverseIndexKey(responseId, reverseKey);
        if (!parsed) {
          continue;
        }
        const { entryId, owner } = parsed;
        if (owner !== undefined) {
          if (!owners.has(owner)) {
            continue;
          }
          keysToDelete.add(reverseKey);
          keysToDelete.add(buildResponseForwardIndexKey(entryId, responseId, owner));
        } else if (owners.size === 0) {
          // Legacy shared keys: preserve prior unconditional cleanup when no owned
          // generation keys were discovered for this response.
          keysToDelete.add(reverseKey);
          keysToDelete.add(`response-cache:${entryId}:${responseId}`);
        }
      }
      return deleteExactKeys(meshCache, keysToDelete);
    },
  );
}

/**
 * Invalidate every cached response associated with any of the given non-empty `@cacheTag` values.
 *
 * Empty tags are ignored (matching write-time indexing). Deletes each cached response payload
 * before removing its forward and reverse index entries so a failed payload deletion leaves
 * the forward index intact for a subsequent retry. Index keys embed a per-write owner so
 * cleanup deletes only the generation discovered in phase 1; a replacement write with a new
 * owner keeps its indexes. Legacy marker-less keys keep prior unconditional cleanup.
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

  // Phase 1: discover response IDs and owners from key names (no value reads).
  const forwardKeysByResponseId = new Map<string, Set<string>>();
  const ownersByResponseId = new Map<string, Set<string>>();
  const tagLookupJobs: PromiseLike<unknown>[] = [];

  for (const tag of uniqueTags) {
    const entryId = getCacheTagEntryId(tag);
    const prefix = `response-cache:${entryId}:`;
    const job = handleMaybePromise(
      () => meshCache.getKeysByPrefix(prefix),
      keys => {
        for (const key of keys) {
          const parsed = parseForwardIndexKey(entryId, key);
          if (!parsed) {
            continue;
          }
          const { responseId, owner } = parsed;
          let forwardKeys = forwardKeysByResponseId.get(responseId);
          if (!forwardKeys) {
            forwardKeys = new Set();
            forwardKeysByResponseId.set(responseId, forwardKeys);
          }
          forwardKeys.add(key);
          if (owner) {
            let owners = ownersByResponseId.get(responseId);
            if (!owners) {
              owners = new Set();
              ownersByResponseId.set(responseId, owners);
            }
            owners.add(owner);
          }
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

  // Phase 2: delete each response payload first, then remove matching index entries.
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
          const owners = ownersByResponseId.get(responseId) ?? new Set<string>();
          const deleteJob = handleMaybePromise(
            () => meshCache.delete(`response-cache:${responseId}`),
            () => cleanupResponseIndexEntries(meshCache, responseId, matchedForwardKeys, owners),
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
