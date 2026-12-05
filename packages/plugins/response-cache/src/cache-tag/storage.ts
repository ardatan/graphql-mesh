import type { KeyValueCache } from '@graphql-mesh/types';
import { handleMaybePromise, isPromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import {
  buildResponseForwardIndexKey,
  getLegacyResponseReverseIndexPrefix,
  getResponseReverseIndexPrefix,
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

/** Attach an early rejection observer so a later sync throw cannot leave the job unhandled. */
export function observePromise(job: PromiseLike<unknown>): PromiseLike<unknown> {
  const settled = Promise.resolve(job);
  settled.catch(() => undefined);
  return settled;
}

/**
 * Deletes exact keys. Started async deletes are always settled, even if a later
 * synchronous delete throws, so their rejections cannot go unhandled.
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
        subJobs.push(observePromise(job));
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
          if (owner !== undefined) {
            if (!owners.has(owner)) {
              continue;
            }
            secondaryKeys.add(reverseKey);
            const namespacedForward = buildResponseForwardIndexKey(entryId, responseId, owner);
            if (!matchedForwardKeys.has(namespacedForward)) {
              secondaryKeys.add(namespacedForward);
            }
            const legacyForward = `response-cache:${entryId}:${responseId}::${owner}`;
            if (!matchedForwardKeys.has(legacyForward)) {
              secondaryKeys.add(legacyForward);
            }
          } else if (owners.size === 0) {
            secondaryKeys.add(reverseKey);
            const legacyForward = `response-cache:${entryId}:${responseId}`;
            if (!matchedForwardKeys.has(legacyForward)) {
              secondaryKeys.add(legacyForward);
            }
          }
        }
      }
      return handleMaybePromise(
        () => deleteExactKeys(meshCache, secondaryKeys),
        () => deleteExactKeys(meshCache, matchedForwardKeys),
      );
    },
  );
}
