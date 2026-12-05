import type { KeyValueCache } from '@graphql-mesh/types';
import { handleMaybePromise, isPromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import {
  buildResponseForwardIndexKey,
  getLegacyResponseReverseIndexPrefix,
  getResponseReverseIndexPrefix,
  isResponseIndexEntryValue,
  parseReverseIndexKey,
} from './index-keys.js';

// Starts with `$` (illegal in GraphQL type names) so tag keys never collide with
// legacy entity keys of the form `${typename}.${id}`.
const CACHE_TAG_ENTRY_PREFIX = '$tag.';
/** Generation sidecar prefix; `$` keeps it disjoint from GraphQL typenames used as entity ids. */
const RESPONSE_OWNER_KEY_PREFIX = 'response-cache:$own:';

/**
 * Lossless encoding for arbitrary JavaScript strings (including lone UTF-16 surrogates
 * and colons) into a safe cache-key segment without throwing URIError.
 */
export function encodeCacheKeySegment(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (
      (code >= 0x30 && code <= 0x39) ||
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a) ||
      code === 0x2d ||
      code === 0x2e ||
      code === 0x5f ||
      code === 0x7e
    ) {
      out += value[i];
    } else if (code <= 0xff) {
      out += `%${code.toString(16).toUpperCase().padStart(2, '0')}`;
    } else {
      out += `%u${code.toString(16).toUpperCase().padStart(4, '0')}`;
    }
  }
  return out;
}

export function getCacheTagEntryId(tag: string): string {
  return `${CACHE_TAG_ENTRY_PREFIX}${encodeCacheKeySegment(tag)}`;
}

/**
 * Entity coordinate used in forward/reverse index prefixes. Encodes the id segment so
 * delimiters inside the id (e.g. `a:b`) cannot extend the prefix and steal unrelated matches.
 */
export function getEntityEntryId(typename: string, id?: number | string): string {
  return `${typename}.${encodeCacheKeySegment(String(id))}`;
}

/**
 * Pre-encoding entity coordinate (`Typename.${id}`). Looked up alongside {@link getEntityEntryId}
 * so caches written before id encoding remain invalidatable.
 */
export function getLegacyEntityEntryId(typename: string, id?: number | string): string {
  return `${typename}.${id}`;
}

/** Sidecar key binding the live payload at `response-cache:${responseId}` to its write generation. */
export function buildResponseOwnerKey(responseId: string): string {
  return `${RESPONSE_OWNER_KEY_PREFIX}${encodeCacheKeySegment(responseId)}`;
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

/** Attach an early rejection observer so a later sync throw cannot leave the job unhandled. */
export function observePromise(job: PromiseLike<unknown>): PromiseLike<unknown> {
  const settled = Promise.resolve(job);
  settled.catch(() => undefined);
  return settled;
}

/**
 * When `delete` returns `false`, Redis may mean "absent" or "DEL failed". Confirm absence
 * before treating the delete as success; propagate when the key remains or the read fails.
 */
function confirmDeletedIfNeeded(
  meshCache: KeyValueCache,
  key: string,
  deleted: boolean | void,
): MaybePromise<void> {
  if (deleted !== false) {
    return undefined;
  }
  return handleMaybePromise(
    () => meshCache.get(key),
    remaining => {
      if (remaining != null) {
        throw new Error(`Failed to delete cache key "${key}"`);
      }
    },
  );
}

/**
 * Deletes exact keys. When a backend reports `false`, confirms the key is absent before
 * succeeding. Started async deletes are always settled, even if a later synchronous delete
 * throws, so their rejections cannot go unhandled.
 */
export function deleteExactKeys(
  meshCache: KeyValueCache,
  keys: Iterable<string>,
): MaybePromise<void> {
  const subJobs: PromiseLike<unknown>[] = [];
  let syncError: unknown;
  let hasSyncError = false;

  for (const key of keys) {
    try {
      const job = meshCache.delete(key);
      if (isPromise(job)) {
        subJobs.push(
          observePromise(
            Promise.resolve(job).then(deleted => confirmDeletedIfNeeded(meshCache, key, deleted)),
          ),
        );
      } else {
        const confirmed = confirmDeletedIfNeeded(meshCache, key, job);
        if (isPromise(confirmed)) {
          subJobs.push(observePromise(confirmed));
        }
      }
    } catch (err) {
      if (!hasSyncError) {
        hasSyncError = true;
        syncError = err;
      }
      break;
    }
  }

  return handleMaybePromise(
    () => settleJobs(subJobs),
    () => {
      if (hasSyncError) {
        throw syncError;
      }
    },
  );
}

function acceptReverseKey(
  meshCache: KeyValueCache,
  reverseKey: string,
  owner: string | undefined,
  owners: Set<string>,
): MaybePromise<boolean> {
  if (owner !== undefined) {
    return owners.has(owner);
  }
  if (owners.size !== 0) {
    return false;
  }
  // Legacy marker-less reverse keys: verify the stored value is an index entry so a custom
  // response payload under the reverse prefix is not deleted as a companion key.
  return handleMaybePromise(
    () => meshCache.get(reverseKey),
    value => isResponseIndexEntryValue(value),
  );
}

/**
 * Removes index keys for one response. Generation-specific keys discovered in phase 1
 * are deleted by exact name. Reverse-prefix keys are removed only when they carry a
 * phase-1 owner (or are legacy keys without an owner segment when no owners were seen).
 */
export function cleanupResponseIndexEntries(
  meshCache: KeyValueCache,
  responseId: string,
  matchedForwardKeys: Set<string>,
  owners: Set<string>,
): MaybePromise<void> {
  const reversePrefixes = [
    getResponseReverseIndexPrefix(responseId),
    getLegacyResponseReverseIndexPrefix(responseId),
  ];
  const reverseJobs: PromiseLike<string[]>[] = [];
  for (const prefix of reversePrefixes) {
    try {
      const job = meshCache.getKeysByPrefix(prefix);
      if (isPromise(job)) {
        reverseJobs.push(observePromise(job) as PromiseLike<string[]>);
      } else {
        reverseJobs.push(Promise.resolve(job));
      }
    } catch (err) {
      reverseJobs.push(Promise.reject(err));
    }
  }

  return handleMaybePromise(
    () => Promise.all(reverseJobs),
    reverseKeyLists => {
      // Delete reverse / companion keys first. Matched forward keys stay until that
      // succeeds so a failed reverse delete leaves the forward key for a retry.
      const secondaryKeys = new Set<string>();
      const acceptJobs: PromiseLike<unknown>[] = [];

      for (const reverseKeys of reverseKeyLists) {
        for (const reverseKey of reverseKeys) {
          // Skip payload keys under the legacy reverse prefix (response-cache:${id}).
          if (reverseKey === `response-cache:${responseId}`) {
            continue;
          }
          const parsed = parseReverseIndexKey(responseId, reverseKey);
          if (!parsed) {
            continue;
          }
          const { entryId, owner } = parsed;
          const accepted = acceptReverseKey(meshCache, reverseKey, owner, owners);
          const recordAccepted = (ok: boolean) => {
            if (!ok) {
              return;
            }
            secondaryKeys.add(reverseKey);
            if (owner !== undefined) {
              const namespacedForward = buildResponseForwardIndexKey(entryId, responseId, owner);
              if (!matchedForwardKeys.has(namespacedForward)) {
                secondaryKeys.add(namespacedForward);
              }
              const legacyForward = `response-cache:${entryId}:${responseId}::${owner}`;
              if (!matchedForwardKeys.has(legacyForward)) {
                secondaryKeys.add(legacyForward);
              }
            } else {
              const legacyForward = `response-cache:${entryId}:${responseId}`;
              if (!matchedForwardKeys.has(legacyForward)) {
                secondaryKeys.add(legacyForward);
              }
            }
          };
          if (isPromise(accepted)) {
            acceptJobs.push(observePromise(Promise.resolve(accepted).then(recordAccepted)));
          } else {
            recordAccepted(accepted);
          }
        }
      }

      return handleMaybePromise(
        () => (acceptJobs.length === 0 ? undefined : Promise.all(acceptJobs)),
        () =>
          handleMaybePromise(
            () => deleteExactKeys(meshCache, secondaryKeys),
            () => deleteExactKeys(meshCache, matchedForwardKeys),
          ),
      );
    },
  );
}
