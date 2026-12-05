import type { ExecutionResult } from 'graphql';
import type { KeyValueCache } from '@graphql-mesh/types';
import { handleMaybePromise, isPromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import { buildResponseForwardIndexKey, buildResponseReverseIndexKey } from './index-keys.js';
import { queueForwardSetWrite, rollbackSetMembers, type PendingSetMember } from './set-index.js';
import {
  buildResponseOwnerKey,
  createResponseIndexEntry,
  deleteExactKeys,
  getCacheTagEntryId,
  getEntityEntryId,
  observePromise,
} from './storage.js';

/** Extra seconds so indexes written before the payload do not expire first. */
const INDEX_TTL_SLACK_SEC = 5;

function settleIndexJobs(subJobs: PromiseLike<unknown>[]): MaybePromise<void> {
  if (subJobs.length === 0) {
    return undefined;
  }
  if (subJobs.length === 1) {
    return Promise.resolve(subJobs[0]).then(() => undefined);
  }
  return Promise.all(subJobs).then(() => undefined);
}

/**
 * Writes entity/tag indexes first, then the generation sidecar and payload. Index write
 * failures roll back only this owner's index keys (and optional Redis set members). Payload
 * write failures keep the indexes so tag/entity invalidation can still discover a payload
 * that the backend may have stored despite a rejected reply. Index TTLs include slack so they
 * outlive the payload. When the cache implements {@link KeyValueCacheSets}, forward membership
 * is also dual-written into a set per entry id for cheaper high-fanout discovery.
 */
export function writeResponseCacheEntry(params: {
  meshCache: KeyValueCache;
  responseId: string;
  data: ExecutionResult;
  entities: Iterable<{ typename: string; id?: number | string }>;
  ttl: number;
  pendingTagsByCacheKey?: Map<string, Set<string>>;
}): MaybePromise<void> {
  const { meshCache, responseId, data, entities, ttl, pendingTagsByCacheKey } = params;
  const payloadTtlConfig = Number.isFinite(ttl) ? { ttl: ttl / 1000 } : undefined;
  const indexTtlConfig = Number.isFinite(ttl)
    ? { ttl: ttl / 1000 + INDEX_TTL_SLACK_SEC }
    : undefined;

  // Consume pending tags before any backend write so a synchronous set() failure
  // cannot leave orphaned Map entries for this responseId.
  const tags = pendingTagsByCacheKey?.get(responseId);
  if (tags) {
    pendingTagsByCacheKey?.delete(responseId);
  }

  const owner =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const indexEntry = createResponseIndexEntry(owner);
  const writtenIndexKeys: string[] = [];
  const pendingSetMembers: PendingSetMember[] = [];
  const indexJobs: PromiseLike<unknown>[] = [];
  let syncIndexError: unknown;
  let hasSyncIndexError = false;

  function onSyncIndexError(err: unknown) {
    if (!hasSyncIndexError) {
      hasSyncIndexError = true;
      syncIndexError = err;
    }
  }

  function queueIndexWrite(key: string) {
    writtenIndexKeys.push(key);
    try {
      const job = meshCache.set(key, indexEntry, indexTtlConfig);
      if (isPromise(job)) {
        indexJobs.push(observePromise(job));
      }
    } catch (err) {
      onSyncIndexError(err);
      throw err;
    }
  }

  function queueForwardIndexes(entryId: string) {
    queueIndexWrite(buildResponseForwardIndexKey(entryId, responseId, owner));
    queueIndexWrite(buildResponseReverseIndexKey(responseId, entryId, owner));
    queueForwardSetWrite({
      meshCache,
      entryId,
      responseId,
      owner,
      ttlConfig: indexTtlConfig,
      pendingSetMembers,
      indexJobs,
      onSyncError: onSyncIndexError,
    });
  }

  try {
    for (const { typename, id } of entities) {
      queueForwardIndexes(getEntityEntryId(typename, id));
    }
    if (tags) {
      for (const tag of tags) {
        if (tag.length === 0) {
          continue;
        }
        queueForwardIndexes(getCacheTagEntryId(tag));
      }
    }
  } catch (err) {
    return handleMaybePromise(
      () => settleIndexJobs(indexJobs),
      () =>
        handleMaybePromise(
          () => rollbackSetMembers(meshCache, pendingSetMembers),
          () =>
            handleMaybePromise(
              () => deleteExactKeys(meshCache, writtenIndexKeys),
              () => {
                throw err;
              },
            ),
        ),
    );
  }

  const rollbackIndexesAndRethrow = (err: unknown) =>
    handleMaybePromise(
      () => rollbackSetMembers(meshCache, pendingSetMembers),
      () =>
        handleMaybePromise(
          () => deleteExactKeys(meshCache, writtenIndexKeys),
          () => {
            throw err;
          },
        ),
    );

  const rethrowKeepingIndexes = (err: unknown): never => {
    // Do not remove forward indexes while the payload outcome is unknown. A rejected
    // set() may still have stored the payload; keeping indexes lets invalidation find it.
    throw err;
  };

  const writePayload = (): MaybePromise<void> => {
    const ownerKey = buildResponseOwnerKey(responseId);
    const payloadKey = `response-cache:${responseId}`;

    const setPayload = (): MaybePromise<void> => {
      try {
        const job = meshCache.set(payloadKey, data, payloadTtlConfig);
        if (isPromise(job)) {
          return Promise.resolve(job).then(() => undefined, rethrowKeepingIndexes);
        }
        return undefined;
      } catch (err) {
        return rethrowKeepingIndexes(err);
      }
    };

    try {
      const ownJob = meshCache.set(ownerKey, owner, payloadTtlConfig);
      if (isPromise(ownJob)) {
        return Promise.resolve(ownJob).then(setPayload, rethrowKeepingIndexes);
      }
      return setPayload();
    } catch (err) {
      return rethrowKeepingIndexes(err);
    }
  };

  // Write indexes before the payload so a failed index write cannot leave a
  // readable payload that tag invalidation cannot discover. On index failure, remove
  // only this owner's index keys (not the payload key) so a concurrent refill
  // at the same responseId stays intact.
  return handleMaybePromise(
    () => settleIndexJobs(indexJobs),
    () => {
      if (hasSyncIndexError) {
        return rollbackIndexesAndRethrow(syncIndexError);
      }
      return writePayload();
    },
    err => rollbackIndexesAndRethrow(err),
  );
}
