import type { KeyValueCache } from '@graphql-mesh/types';
import { handleMaybePromise, isPromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import {
  buildResponseForwardIndexKey,
  getLegacyResponseForwardIndexPrefix,
  getResponseForwardIndexPrefix,
  isResponseIndexEntryValue,
  parseForwardIndexKey,
} from './index-keys.js';
import {
  collectSetForwardMembers,
  removeCollectedSetMembers,
  type PendingSetMember,
} from './set-index.js';
import {
  buildResponseOwnerKey,
  cleanupResponseIndexEntries,
  deleteExactKeys,
  getCacheTagEntryId,
  getEntityEntryId,
  getLegacyEntityEntryId,
  observePromise,
} from './storage.js';

function collectForwardIndexKeys(
  meshCache: KeyValueCache,
  entryIds: Iterable<string>,
): MaybePromise<{
  forwardKeysByResponseId: Map<string, Set<string>>;
  ownersByResponseId: Map<string, Set<string>>;
  setMembersByResponseId: Map<string, PendingSetMember[]>;
}> {
  const forwardKeysByResponseId = new Map<string, Set<string>>();
  const ownersByResponseId = new Map<string, Set<string>>();
  const setMembersByResponseId = new Map<string, PendingSetMember[]>();
  const lookupJobs: PromiseLike<unknown>[] = [];
  const entryIdList = [...entryIds];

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

  function recordSetMember(
    responseId: string,
    owner: string,
    entryId: string,
    setKey: string,
    member: string,
  ) {
    recordKey(responseId, buildResponseForwardIndexKey(entryId, responseId, owner), owner);
    let list = setMembersByResponseId.get(responseId);
    if (!list) {
      list = [];
      setMembersByResponseId.set(responseId, list);
    }
    list.push({ setKey, member });
  }

  function acceptParsedKey(entryId: string, key: string): MaybePromise<void> {
    const parsed = parseForwardIndexKey(entryId, key);
    if (!parsed) {
      return undefined;
    }
    const { responseId, owner } = parsed;
    // Always verify the stored value is an index marker. Custom response IDs such as
    // `$tag.blue:catalog::suffix` or `fwd:$tag.blue:catalog::suffix` produce payload keys
    // that pass owner / namespaced prefix checks but must not become deletion targets.
    return handleMaybePromise(
      () => meshCache.get(key),
      value => {
        if (isResponseIndexEntryValue(value)) {
          recordKey(responseId, key, owner);
        }
      },
    );
  }

  for (const entryId of entryIdList) {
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

  const setJob = collectSetForwardMembers(
    meshCache,
    entryIdList,
    (responseId, owner, setKey, member, entryId) => {
      recordSetMember(responseId, owner, entryId, setKey, member);
    },
  );

  return handleMaybePromise(
    () => {
      const jobs = [...lookupJobs];
      if (isPromise(setJob)) {
        jobs.push(observePromise(setJob));
      }
      return jobs.length === 0 ? undefined : Promise.all(jobs);
    },
    () => ({ forwardKeysByResponseId, ownersByResponseId, setMembersByResponseId }),
  );
}

function deletePayloadIfGenerationMatches(
  meshCache: KeyValueCache,
  responseId: string,
  owners: Set<string>,
): MaybePromise<'deleted' | 'skipped' | 'preserve'> {
  const payloadKey = `response-cache:${responseId}`;
  const ownerKey = buildResponseOwnerKey(responseId);

  return handleMaybePromise(
    () => meshCache.get(ownerKey),
    currentOwner => {
      if (
        owners.size > 0 &&
        typeof currentOwner === 'string' &&
        currentOwner.length > 0 &&
        !owners.has(currentOwner)
      ) {
        // Live payload belongs to a newer generation; only retire this generation's indexes.
        return 'skipped' as const;
      }

      const dropOwnerIfStillOurs = (): MaybePromise<'deleted'> =>
        handleMaybePromise(
          () => meshCache.get(ownerKey),
          latestOwner => {
            // A concurrent refill may already have written a newer generation sidecar.
            if (
              typeof latestOwner === 'string' &&
              latestOwner.length > 0 &&
              owners.size > 0 &&
              !owners.has(latestOwner)
            ) {
              return 'deleted' as const;
            }
            return handleMaybePromise(
              () => deleteExactKeys(meshCache, [ownerKey]),
              () => 'deleted' as const,
            );
          },
        );

      return handleMaybePromise(
        () => meshCache.delete(payloadKey),
        deleted => {
          if (deleted === true) {
            return dropOwnerIfStillOurs();
          }
          if (deleted !== false) {
            // Adapters that return void: treat as success and drop the generation sidecar.
            return dropOwnerIfStillOurs();
          }
          // Redis returns false for both missing and failed DEL. Confirm absence; if the
          // follow-up get fails, preserve forward indexes for a retry.
          return handleMaybePromise(
            () => meshCache.get(payloadKey),
            remaining => {
              if (remaining != null) {
                return 'preserve' as const;
              }
              return dropOwnerIfStillOurs();
            },
          );
        },
      );
    },
  );
}

function invalidateDiscoveredResponses(
  meshCache: KeyValueCache,
  forwardKeysByResponseId: Map<string, Set<string>>,
  ownersByResponseId: Map<string, Set<string>>,
  setMembersByResponseId: Map<string, PendingSetMember[]>,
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
      const setMembers = setMembersByResponseId.get(responseId) ?? [];
      const deleteJob = handleMaybePromise(
        () => deletePayloadIfGenerationMatches(meshCache, responseId, owners),
        outcome => {
          if (outcome === 'preserve') {
            throw new Error(
              `Failed to delete response cache payload for "${responseId}"; preserving forward indexes`,
            );
          }
          return handleMaybePromise(
            () => cleanupResponseIndexEntries(meshCache, responseId, matchedForwardKeys, owners),
            () => removeCollectedSetMembers(meshCache, setMembers),
          );
        },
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
 * owner keeps its indexes. Forward matches are accepted only when the stored value is an
 * index entry (so custom response payloads are not mistaken for tag indexes). A generation
 * sidecar binds the live payload so a retired tag cannot evict a newer refill. When the cache
 * implements set operations, forward membership is also read from per-entry sets.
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
    ({ forwardKeysByResponseId, ownersByResponseId, setMembersByResponseId }) =>
      invalidateDiscoveredResponses(
        meshCache,
        forwardKeysByResponseId,
        ownersByResponseId,
        setMembersByResponseId,
      ),
  );
}

/**
 * Invalidate cached responses linked to the given entity coordinates. Removes the matched
 * generation's reverse indexes after a successful payload delete so retired owners do not
 * accumulate under the reverse prefix. Typename-only entities (no id) use the same
 * `Typename.undefined` coordinate that the write path indexes. Encoded entity ids are looked
 * up together with legacy unencoded coordinates so pre-upgrade entries remain invalidatable.
 */
export function invalidateResponseCacheByEntities(
  meshCache: KeyValueCache,
  entities: Iterable<{ typename: string; id?: number | string }>,
): MaybePromise<void> {
  const entryIds: string[] = [];
  const seen = new Set<string>();
  for (const { typename, id } of entities) {
    const encoded = getEntityEntryId(typename, id);
    if (!seen.has(encoded)) {
      seen.add(encoded);
      entryIds.push(encoded);
    }
    const legacy = getLegacyEntityEntryId(typename, id);
    if (!seen.has(legacy)) {
      seen.add(legacy);
      entryIds.push(legacy);
    }
  }
  if (entryIds.length === 0) {
    return undefined;
  }

  return handleMaybePromise(
    () => collectForwardIndexKeys(meshCache, entryIds),
    ({ forwardKeysByResponseId, ownersByResponseId, setMembersByResponseId }) =>
      invalidateDiscoveredResponses(
        meshCache,
        forwardKeysByResponseId,
        ownersByResponseId,
        setMembersByResponseId,
      ),
  );
}
