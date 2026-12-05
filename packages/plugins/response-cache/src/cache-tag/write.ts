import type { ExecutionResult } from 'graphql';
import type { KeyValueCache } from '@graphql-mesh/types';
import { handleMaybePromise, isPromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import { buildResponseForwardIndexKey, buildResponseReverseIndexKey } from './index-keys.js';
import {
  createResponseIndexEntry,
  deleteExactKeys,
  getCacheTagEntryId,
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
 * Writes entity/tag indexes first, then the payload. Index failures and payload failures
 * roll back only this owner's index keys. Index TTLs include slack so they outlive the payload.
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
  const indexJobs: PromiseLike<unknown>[] = [];
  let syncIndexError: unknown;
  let hasSyncIndexError = false;

  function queueIndexWrite(key: string) {
    writtenIndexKeys.push(key);
    try {
      const job = meshCache.set(key, indexEntry, indexTtlConfig);
      if (isPromise(job)) {
        indexJobs.push(observePromise(job));
      }
    } catch (err) {
      if (!hasSyncIndexError) {
        hasSyncIndexError = true;
        syncIndexError = err;
      }
      throw err;
    }
  }

  try {
    for (const { typename, id } of entities) {
      const entryId = `${typename}.${id}`;
      queueIndexWrite(buildResponseForwardIndexKey(entryId, responseId, owner));
      queueIndexWrite(buildResponseReverseIndexKey(responseId, entryId, owner));
    }
    if (tags) {
      for (const tag of tags) {
        if (tag.length === 0) {
          continue;
        }
        const entryId = getCacheTagEntryId(tag);
        queueIndexWrite(buildResponseForwardIndexKey(entryId, responseId, owner));
        queueIndexWrite(buildResponseReverseIndexKey(responseId, entryId, owner));
      }
    }
  } catch (err) {
    return handleMaybePromise(
      () => settleIndexJobs(indexJobs),
      () =>
        handleMaybePromise(
          () => deleteExactKeys(meshCache, writtenIndexKeys),
          () => {
            throw err;
          },
        ),
    );
  }

  const rollbackIndexesAndRethrow = (err: unknown) =>
    handleMaybePromise(
      () => deleteExactKeys(meshCache, writtenIndexKeys),
      () => {
        throw err;
      },
    );

  const writePayload = (): MaybePromise<void> => {
    try {
      const job = meshCache.set(`response-cache:${responseId}`, data, payloadTtlConfig);
      if (isPromise(job)) {
        return Promise.resolve(job).then(() => undefined, rollbackIndexesAndRethrow);
      }
      return undefined;
    } catch (err) {
      return rollbackIndexesAndRethrow(err);
    }
  };

  // Write indexes before the payload so a failed index write cannot leave a
  // readable payload that tag invalidation cannot discover. On failure, remove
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
