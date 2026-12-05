import type { KeyValueCache } from '@graphql-mesh/types';
import { handleMaybePromise, isPromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import {
  getLegacyResponseForwardIndexPrefix,
  getResponseForwardIndexPrefix,
  isResponseIndexEntryValue,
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

  function recordKey(responseId: string, key: string, owner?: string) {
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

  function acceptParsedKey(entryId: string, key: string): MaybePromise<void> {
    const parsed = parseForwardIndexKey(entryId, key);
    if (!parsed) {
      return undefined;
    }
    const { responseId, owner, legacy } = parsed;
    // Namespaced keys are unambiguous. Owned legacy keys include `::owner` and cannot
    // equal a payload key. Bare legacy matches can be custom response payloads such as
    // `response-cache:$tag.blue:catalog` and must be verified as index entry values.
    if (!legacy || owner) {
      recordKey(responseId, key, owner);
      return undefined;
    }
    return handleMaybePromise(
      () => meshCache.get(key),
      value => {
        if (isResponseIndexEntryValue(value)) {
          recordKey(responseId, key, owner);
        }
      },
    );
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
            const perKeyJobs: PromiseLike<unknown>[] = [];
            for (const key of keys) {
              const accepted = acceptParsedKey(entryId, key);
              if (isPromise(accepted)) {
                perKeyJobs.push(observePromise(accepted));
              }
            }
            if (perKeyJobs.length === 0) {
              return undefined;
            }
            if (perKeyJobs.length === 1) {
              return perKeyJobs[0];
            }
            return Promise.all(perKeyJobs);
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
      const payloadKey = `response-cache:${responseId}`;
      // Delete the payload, then confirm absence before dropping forward indexes.
      // Mesh Redis returns false both for a missing key and a failed DEL. Preserve
      // forward indexes only when delete reports false and the payload is still
      // readable. A successful delete followed by a concurrent refill still cleans
      // this generation's indexes without deleting the replacement payload again.
      const deleteJob = handleMaybePromise(
        () => meshCache.delete(payloadKey),
        deleted =>
          handleMaybePromise(
            () => meshCache.get(payloadKey),
            remaining => {
              if (remaining != null && deleted === false) {
                throw new Error(
                  `Failed to delete response cache payload for "${responseId}"; preserving forward indexes`,
                );
              }
              return cleanupResponseIndexEntries(meshCache, responseId, matchedForwardKeys, owners);
            },
          ),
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
 * owner keeps its indexes. Legacy marker-less keys keep prior unconditional cleanup when the
 * stored value is verified as an index entry (so custom response payloads are not mistaken
 * for tag indexes).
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
 * accumulate under the reverse prefix. Typename-only entities (no id) use the same
 * `Typename.undefined` coordinate that the write path indexes.
 */
export function invalidateResponseCacheByEntities(
  meshCache: KeyValueCache,
  entities: Iterable<{ typename: string; id?: number | string }>,
): MaybePromise<void> {
  const entryIds: string[] = [];
  for (const { typename, id } of entities) {
    // Match the write path: `${typename}.${id}` becomes `Item.undefined` when id is absent.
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
