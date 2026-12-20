import { isKeyValueCacheSets, type KeyValueCache } from '@graphql-mesh/types';
import type { RateLimitChargeReceipt } from './bucket-types.js';

/** Recovery lease for a charge whose request has not settled yet. */
export const PENDING_LEASE_MS = 60_000;

export function pendingCacheKey(cacheKey: string, pendingId: string): string {
  return `${cacheKey}:pending:${pendingId}`;
}

export function pendingFinalizedKey(cacheKey: string, pendingId: string): string {
  return `${pendingCacheKey(cacheKey, pendingId)}:finalized`;
}

function pendingIndexKey(key: string): string {
  return `${key}:pending-index`;
}

function pendingIndexMemberKey(key: string, pendingId: string): string {
  return `${pendingIndexKey(key)}:${pendingId}`;
}

function pendingIndexTtlSeconds(windowMs: number): number {
  return Math.max(windowMs / 1000, PENDING_LEASE_MS / 1000);
}

export async function rememberPendingIndex(
  cache: KeyValueCache,
  cacheKey: string,
  pendingId: string,
  windowMs: number,
) {
  const ttl = pendingIndexTtlSeconds(windowMs);
  // Set membership is atomic across limiter instances. A shared array
  // read-modify-write can drop a peer's pending id.
  if (isKeyValueCacheSets(cache)) {
    await cache.addSetMembers(pendingIndexKey(cacheKey), [pendingId], { ttl });
    return;
  }
  // Each pending id owns its index key, so a concurrent writer cannot
  // overwrite another instance's membership.
  await cache.set(pendingIndexMemberKey(cacheKey, pendingId), windowMs, { ttl });
}

export async function readPendingIndex(cache: KeyValueCache, key: string): Promise<string[]> {
  const ids = new Set<string>();
  if (isKeyValueCacheSets(cache)) {
    for (const pendingId of await cache.getSetMembers(pendingIndexKey(key))) {
      ids.add(pendingId);
    }
  } else {
    const prefix = `${pendingIndexKey(key)}:`;
    for (const marker of await cache.getKeysByPrefix(prefix)) {
      const pendingId = marker.slice(prefix.length);
      if (pendingId) {
        ids.add(pendingId);
      }
    }
  }
  // Older index entries were stored as one array on the bucket key.
  // A Redis set cannot be read with GET, so only the portable index uses that array.
  if (!isKeyValueCacheSets(cache)) {
    const legacy = await cache.get(pendingIndexKey(key));
    if (Array.isArray(legacy)) {
      for (const pendingId of legacy) {
        if (typeof pendingId === 'string') {
          ids.add(pendingId);
        }
      }
    }
  }
  return [...ids];
}

async function remainingIndexTtlSeconds(
  cache: KeyValueCache,
  cacheKey: string,
  pendingIds: string[],
) {
  let ttlMs = PENDING_LEASE_MS;
  for (const pendingId of pendingIds) {
    const stored = (await cache.get(pendingCacheKey(cacheKey, pendingId))) as
      | {
          receipt?: RateLimitChargeReceipt;
          expiresAt?: number;
        }
      | undefined;
    if (stored?.receipt?.windowMs) {
      ttlMs = Math.max(ttlMs, stored.receipt.windowMs);
    }
    if (stored?.expiresAt) {
      ttlMs = Math.max(ttlMs, stored.expiresAt - Date.now());
    }
  }
  return Math.max(ttlMs / 1000, PENDING_LEASE_MS / 1000);
}

export async function dropPendingIndex(cache: KeyValueCache, cacheKey: string, pendingId: string) {
  const indexKey = pendingIndexKey(cacheKey);
  if (isKeyValueCacheSets(cache)) {
    await cache.removeSetMembers(indexKey, [pendingId]);
    const remaining = await cache.getSetMembers(indexKey);
    if (remaining.length === 0) {
      // Do not delete the set. Another instance can add a pending id after
      // this empty read, and a delete would drop that id.
      return;
    }
    // Keep the set until every remaining pending record can still expire.
    await cache.addSetMembers(indexKey, [remaining[0]!], {
      ttl: await remainingIndexTtlSeconds(cache, cacheKey, remaining),
    });
    return;
  }
  await cache.delete(pendingIndexMemberKey(cacheKey, pendingId));
  const legacy = await cache.get(indexKey);
  if (!Array.isArray(legacy)) {
    return;
  }
  const next = legacy.filter(id => id !== pendingId);
  if (next.length === 0) {
    await cache.delete(indexKey);
    return;
  }
  await cache.set(indexKey, next, {
    ttl: await remainingIndexTtlSeconds(
      cache,
      cacheKey,
      next.filter((id): id is string => typeof id === 'string'),
    ),
  });
}

export async function deletePendingRecord(
  cache: KeyValueCache,
  pendingKey: string,
): Promise<'deleted' | 'missing' | 'failed'> {
  const deleted = await cache.delete(pendingKey);
  const remaining = await cache.get(pendingKey);
  if (remaining != null) {
    return 'failed';
  }
  // Redis returns false when this caller did not remove the key. Treat
  // that as a lost claim so a peer's delete is not refunded twice.
  if (deleted === false) {
    return 'missing';
  }
  return 'deleted';
}
