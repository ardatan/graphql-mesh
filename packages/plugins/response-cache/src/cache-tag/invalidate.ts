import type { KeyValueCache } from '@graphql-mesh/types';
import { handleMaybePromise, isPromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import {
  getLegacyResponseForwardIndexPrefix,
  getResponseForwardIndexPrefix,
  parseForwardIndexKey,
} from './index-keys.js';
import { cleanupResponseIndexEntries, getCacheTagEntryId, observePromise } from './storage.js';

function collectForwardIndexKeys(
  meshCache: KeyValueCache,
  entryIds: Iterable<string>,
): MaybePromise<{
  forwardKeysByResponseId: Map<string, Set<string>>;
  ownersByResponseId: Map<string, Set<string>>;
}> {
  const forwardKeysByResponseId = new Map<string, Set<string>>();
  const ownersByResponseId = new Map<string, Set<string>>();
  const lookupJobs: PromiseLike<unknown>[] = [];

  function recordKey(entryId: string, key: string) {
    const parsed = parseForwardIndexKey(entryId, key);
    if (!parsed) {
      return;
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

  for (const entryId of entryIds) {
    for (const prefix of [
      getResponseForwardIndexPrefix(entryId),
      getLegacyResponseForwardIndexPrefix(entryId),
    ]) {
      let job: MaybePromise<unknown>;
      try {
        job = handleMaybePromise(
          () => meshCache.getKeysByPrefix(prefix),
          keys => {
            for (const key of keys) {
              recordKey(entryId, key);
            }
          },
        );
      } catch (err) {
        job = Promise.reject(err);
      }
      if (isPromise(job)) {
        lookupJobs.push(observePromise(job));
      }
    }
  }

  return handleMaybePromise(
    () => (lookupJobs.length === 0 ? undefined : Promise.all(lookupJobs)),
    () => ({ forwardKeysByResponseId, ownersByResponseId }),
  );
}

function invalidateDiscoveredResponses(
  meshCache: KeyValueCache,
  forwardKeysByResponseId: Map<string, Set<string>>,
  ownersByResponseId: Map<string, Set<string>>,
): MaybePromise<void> {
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

  const entryIds = [...uniqueTags].map(tag => getCacheTagEntryId(tag));
  return handleMaybePromise(
    () => collectForwardIndexKeys(meshCache, entryIds),
    ({ forwardKeysByResponseId, ownersByResponseId }) =>
      invalidateDiscoveredResponses(meshCache, forwardKeysByResponseId, ownersByResponseId),
  );
}

/**
 * Invalidate cached responses linked to the given entity coordinates. Removes the matched
 * generation's reverse indexes after a successful payload delete so retired owners do not
 * accumulate under the reverse prefix.
 */
export function invalidateResponseCacheByEntities(
  meshCache: KeyValueCache,
  entities: Iterable<{ typename: string; id?: number | string }>,
): MaybePromise<void> {
  const entryIds: string[] = [];
  for (const { typename, id } of entities) {
    if (id === undefined) {
      continue;
    }
    entryIds.push(`${typename}.${id}`);
  }
  if (entryIds.length === 0) {
    return undefined;
  }

  return handleMaybePromise(
    () => collectForwardIndexKeys(meshCache, entryIds),
    ({ forwardKeysByResponseId, ownersByResponseId }) =>
      invalidateDiscoveredResponses(meshCache, forwardKeysByResponseId, ownersByResponseId),
  );
}
