import type { KeyValueCache } from '@graphql-mesh/types';
import type { RateLimitChargeReceipt } from './bucket-types.js';
import {
  deletePendingRecord,
  dropPendingIndex,
  PENDING_LEASE_MS,
  pendingCacheKey,
  pendingFinalizedKey,
  rememberPendingIndex,
} from './pending-index.js';
import { entryId, refundCacheKey, type RefundEntry } from './portable-consume.js';
import { refundRedisCharge } from './redis-atomic.js';

export async function refundSettledCharge(
  cache: KeyValueCache,
  useRedis: boolean,
  receipt: RateLimitChargeReceipt,
) {
  if (receipt.refunded) {
    return;
  }
  receipt.refunded = true;
  if (useRedis && receipt.members && receipt.idempotencyKey) {
    await refundRedisCharge(cache, receipt.cacheKey, receipt.members, receipt.idempotencyKey);
  } else {
    // Record the refund beside the bucket. Rewriting the timestamp array
    // can drop a peer replica's admission that landed after this read.
    const refundKey = refundCacheKey(receipt.cacheKey);
    const chargeId = receipt.chargeId ?? receipt.pendingId;
    let lastError: unknown;
    let wrote = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const stored = ((await cache.get(refundKey)) as RefundEntry[] | undefined) ?? [];
        const already = chargeId ? stored.some(entry => entryId(entry) === chargeId) : false;
        if (!already) {
          const next = [
            ...stored,
            ...Array.from({ length: receipt.cost }, () =>
              chargeId ? { t: receipt.timestamp, id: chargeId } : receipt.timestamp,
            ),
          ];
          await cache.set(refundKey, next, { ttl: receipt.windowMs / 1000 });
        }
        wrote = true;
        break;
      } catch (error) {
        lastError = error;
      }
    }
    if (!wrote) {
      receipt.refunded = false;
      throw lastError;
    }
  }
  if (receipt.pendingId) {
    const outcome = await deletePendingRecord(
      cache,
      pendingCacheKey(receipt.cacheKey, receipt.pendingId),
    );
    if (outcome === 'failed') {
      throw new Error('pending rate-limit record delete failed');
    }
    await dropPendingIndex(cache, receipt.cacheKey, receipt.pendingId);
  }
}

async function writeFinalizedReceipt(cache: KeyValueCache, receipt: RateLimitChargeReceipt) {
  const pendingId = receipt.pendingId!;
  const ttl = Math.max(receipt.windowMs / 1000, PENDING_LEASE_MS / 1000);
  const payload = { receipt, expiresAt: Date.now() + PENDING_LEASE_MS, finalized: true };
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await cache.set(pendingCacheKey(receipt.cacheKey, pendingId), payload, { ttl });
      return;
    } catch (error) {
      lastError = error;
    }
  }
  // The record rewrite failed. A separate marker still stops lease recovery
  // from refunding a charge whose request already succeeded.
  try {
    await cache.set(pendingFinalizedKey(receipt.cacheKey, pendingId), true, { ttl });
  } catch {
    throw lastError;
  }
}

export async function releasePendingReceipts(
  cache: KeyValueCache,
  receipts: readonly RateLimitChargeReceipt[],
) {
  let firstError: unknown;
  for (const receipt of receipts) {
    // A failed refund stays recoverable. Deleting its record would leave
    // the abandoned debit in the bucket until the window expires.
    if (!receipt.pendingId || receipt.refundFailed || receipt.refunded) {
      continue;
    }
    receipt.finalized = true;
    const pendingKey = pendingCacheKey(receipt.cacheKey, receipt.pendingId);
    try {
      const outcome = await deletePendingRecord(cache, pendingKey);
      if (outcome === 'failed') {
        await writeFinalizedReceipt(cache, receipt);
        continue;
      }
      await dropPendingIndex(cache, receipt.cacheKey, receipt.pendingId);
    } catch (error) {
      firstError ??= error;
    }
  }
  if (firstError) {
    throw firstError;
  }
}

export async function finalizePendingReceipts(
  cache: KeyValueCache,
  receipts: readonly RateLimitChargeReceipt[],
) {
  let firstError: unknown;
  for (const receipt of receipts) {
    if (!receipt.pendingId || receipt.refundFailed || receipt.refunded) {
      continue;
    }
    receipt.finalized = true;
    try {
      await writeFinalizedReceipt(cache, receipt);
    } catch (error) {
      firstError ??= error;
    }
  }
  if (firstError) {
    throw firstError;
  }
}

export async function refreshPendingReceipt(cache: KeyValueCache, receipt: RateLimitChargeReceipt) {
  const ttl = Math.max(receipt.windowMs / 1000, PENDING_LEASE_MS / 1000);
  await cache.set(
    pendingCacheKey(receipt.cacheKey, receipt.pendingId!),
    { receipt, expiresAt: Date.now() + PENDING_LEASE_MS },
    { ttl },
  );
  await rememberPendingIndex(cache, receipt.cacheKey, receipt.pendingId!, receipt.windowMs);
}
