import type { KeyValueCache } from '@graphql-mesh/types';
import { handleMaybePromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import {
  getBucketCacheKey,
  getBucketKey,
  getFieldIdentity,
  parseWindowMs,
  rateLimitCallCost,
} from './bucket-identity.js';
import type { RateLimitChargeReceipt, RateLimitCheckFn, RateLimitLimiter } from './bucket-types.js';
import {
  deletePendingRecord,
  dropPendingIndex,
  PENDING_LEASE_MS,
  pendingCacheKey,
  pendingFinalizedKey,
  readPendingIndex,
  rememberPendingIndex,
} from './pending-index.js';
import {
  finalizePendingReceipts,
  refreshPendingReceipt,
  refundSettledCharge,
  releasePendingReceipts,
} from './pending-settlement.js';
import { consumeViaGetSet, entryId, refundCacheKey, type RefundEntry } from './portable-consume.js';
import { atomicConsumeDetailed, isRedisCacheBackend, refundRedisCharge } from './redis-atomic.js';

export type {
  RateLimitChargeReceipt,
  RateLimitCheckFn,
  RateLimitCheckOptions,
  RateLimitLimiter,
} from './bucket-types.js';
export {
  getBucketKey,
  getFieldIdentity,
  parseWindowMs,
  rateLimitCallCost,
} from './bucket-identity.js';

/**
 * Mesh-owned limiter: RedisCache gets atomic Lua via the plugin adapter;
 * every other KeyValueCache uses get/set (+ pendingBuckets serialization).
 */
// Limiters that share one cache object also share successful charges whose
// finalization writes failed. A second limiter must not refund those charges
// before a marker can be stored.
const finalizationsByCache = new WeakMap<KeyValueCache, Map<string, number>>();

function finalizationsFor(cache: KeyValueCache): Map<string, number> {
  const existing = finalizationsByCache.get(cache);
  if (existing) {
    return existing;
  }
  const created = new Map<string, number>();
  finalizationsByCache.set(cache, created);
  return created;
}

export function createRateLimiter(
  cache: KeyValueCache,
  getStore?: (context: unknown) => { pendingReceipts: RateLimitChargeReceipt[] } | undefined,
): RateLimitLimiter {
  const pendingBuckets = new Map<string, Promise<string | undefined>>();
  const unpersistedFinalizations = finalizationsFor(cache);
  let retryFinalization: ReturnType<typeof setInterval> | undefined;
  // One duck-type: Redis needs Lua for cross-instance atomicity; get/set over-admits there.
  const useRedis = isRedisCacheBackend(cache);

  const rememberUnpersistedFinalization = (receipts: readonly RateLimitChargeReceipt[]) => {
    for (const receipt of receipts) {
      if (!receipt.pendingId || receipt.refunded || receipt.refundFailed || !receipt.finalized) {
        continue;
      }
      unpersistedFinalizations.set(
        pendingCacheKey(receipt.cacheKey, receipt.pendingId),
        Date.now() + Math.max(receipt.windowMs, PENDING_LEASE_MS),
      );
    }
    if (retryFinalization || unpersistedFinalizations.size === 0) {
      return;
    }
    // Keep trying the marker write. Another process can refund only while
    // that write is still failing and this process has not stored the marker.
    retryFinalization = setInterval(() => {
      persistRememberedFinalizations().catch(() => undefined);
    }, 1_000);
    retryFinalization.unref?.();
  };

  const persistRememberedFinalizations = async () => {
    const now = Date.now();
    for (const [pendingKey, until] of unpersistedFinalizations) {
      if (until <= now) {
        unpersistedFinalizations.delete(pendingKey);
        continue;
      }
      try {
        await cache.set(`${pendingKey}:finalized`, true, {
          ttl: Math.max((until - now) / 1000, PENDING_LEASE_MS / 1000),
        });
        unpersistedFinalizations.delete(pendingKey);
      } catch {
        // The shared memory record still protects limiters on this cache.
      }
    }
    if (unpersistedFinalizations.size === 0 && retryFinalization) {
      clearInterval(retryFinalization);
      retryFinalization = undefined;
    }
  };

  function enqueue<T>(bucket: string, run: () => Promise<T>): Promise<T> {
    const previous = pendingBuckets.get(bucket) ?? Promise.resolve(undefined);
    const current = previous.catch(() => undefined).then(run);
    const settled = current.then(
      () => undefined,
      () => undefined,
    );
    pendingBuckets.set(bucket, settled);
    return current.finally(() => {
      if (pendingBuckets.get(bucket) === settled) {
        pendingBuckets.delete(bucket);
      }
    });
  }

  const runCheck: RateLimitCheckFn = (fieldName, params, options) => {
    const windowMs = parseWindowMs(options.window);
    const identityArgs = options.identityArgs ?? [];
    const fieldIdentity = getFieldIdentity(fieldName, identityArgs, params.args);
    const contextIdentity = String(params.context);
    const rawMax = options.max;
    const maxCalls = rawMax == null ? 5 : Number(rawMax);
    if (!Number.isFinite(maxCalls) || maxCalls < 0) {
      throw new Error(
        `Rate limit max must be a finite non-negative number (got ${String(rawMax)})`,
      );
    }
    const callCount = rateLimitCallCost(params.args, options.arrayLengthField);
    const timestamp = Date.now();
    const limitedMessage = options.message || `You are trying to access '${fieldName}' too often`;
    const bucket = getBucketKey(
      fieldName,
      params.context,
      params.args,
      options.identityArgs,
      windowMs,
    );

    const storePending = getStore?.(options.executionContext);

    const rememberCharge = async (receipt: RateLimitChargeReceipt) => {
      // A helper call with no execution owner is a completed charge. A pending
      // lease with nobody to release it would later refund successful work.
      if (!storePending) {
        receipt.finalized = true;
        options.onCharge?.(receipt);
        return;
      }
      const pendingId = `${receipt.timestamp}-${Math.random().toString(16).slice(2)}`;
      receipt.pendingId = pendingId;
      receipt.chargeId ??= pendingId;
      try {
        await cache.set(
          pendingCacheKey(receipt.cacheKey, pendingId),
          { receipt, expiresAt: Date.now() + PENDING_LEASE_MS },
          { ttl: Math.max(receipt.windowMs / 1000, PENDING_LEASE_MS / 1000) },
        );
        await rememberPendingIndex(cache, receipt.cacheKey, pendingId, receipt.windowMs);
      } catch {
        // The debit already landed. Keep the receipt so this invocation can
        // still refund it if a later ceiling fails.
        receipt.pendingId = undefined;
      }
      storePending.pendingReceipts.push(receipt);
      options.onCharge?.(receipt);
    };

    const refundReceipt = async (receipt: RateLimitChargeReceipt) => {
      if (receipt.refunded) {
        return;
      }
      receipt.refunded = true;
      if (useRedis && receipt.members && receipt.idempotencyKey) {
        await refundRedisCharge(cache, receipt.cacheKey, receipt.members, receipt.idempotencyKey);
      } else {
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
            receipt.refunded = false;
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
    };

    const recoverExpired = async (key: string) => {
      let pendingIds: string[] = [];
      try {
        pendingIds = await readPendingIndex(cache, key);
      } catch {
        // Recovery is best-effort. A failed index read must not block the
        // quota decision that the merge-base limiter could still make.
        return;
      }
      for (const pendingId of pendingIds) {
        const pendingKey = pendingCacheKey(key, pendingId);
        const stored = (await cache.get(pendingKey)) as
          | {
              receipt?: RateLimitChargeReceipt;
              expiresAt?: number;
              finalized?: boolean;
            }
          | undefined;
        const finalizedMarker = await cache.get(pendingFinalizedKey(key, pendingId));
        const rememberedUntil = unpersistedFinalizations.get(pendingKey);
        if (rememberedUntil != null && rememberedUntil <= Date.now()) {
          unpersistedFinalizations.delete(pendingKey);
        }
        if (rememberedUntil != null && rememberedUntil > Date.now()) {
          // The cache could not record finalization. Persist the marker now
          // that reads work again, and keep the successful charge either way.
          try {
            await cache.set(pendingFinalizedKey(key, pendingId), true, {
              ttl: Math.max(
                (stored?.receipt?.windowMs ?? PENDING_LEASE_MS) / 1000,
                PENDING_LEASE_MS / 1000,
              ),
            });
            unpersistedFinalizations.delete(pendingKey);
          } catch {
            // The shared memory record still protects limiters on this cache.
          }
          continue;
        }
        if (
          !stored?.receipt ||
          stored.finalized ||
          finalizedMarker ||
          (stored.expiresAt ?? 0) > Date.now()
        ) {
          continue;
        }
        // Claim the record before refunding so a later request does not
        // apply the same tombstone twice. Restore it if the refund fails.
        const claimed = await deletePendingRecord(cache, pendingKey);
        if (claimed !== 'deleted') {
          continue;
        }
        try {
          await refundReceipt(stored.receipt);
          await dropPendingIndex(cache, key, pendingId);
        } catch (error) {
          await cache.set(pendingKey, stored, {
            ttl: Math.max(stored.receipt.windowMs / 1000, PENDING_LEASE_MS / 1000),
          });
          throw error;
        }
      }
    };

    const admit = (): MaybePromise<boolean> => {
      return handleMaybePromise(
        () => getBucketCacheKey(contextIdentity, fieldIdentity, windowMs),
        key => {
          return handleMaybePromise(
            // Recover before the consuming check. A refused write must not
            // record a rejection for capacity that an expired debit still holds.
            () => recoverExpired(key),
            () => admitAfterRecovery(key),
          );
        },
      );
    };

    const admitAfterRecovery = (key: string): MaybePromise<boolean> => {
      if (useRedis) {
        return handleMaybePromise(
          () =>
            atomicConsumeDetailed(cache, {
              key,
              windowMs,
              max: maxCalls,
              cost: callCount,
              uncountRejected: options.uncountRejected,
              readOnly: options.readOnly,
              timestamp,
            }),
          result => {
            if (result.admitted && !options.readOnly) {
              return handleMaybePromise(
                () =>
                  rememberCharge({
                    cacheKey: key,
                    bucket,
                    windowMs,
                    timestamp,
                    cost: callCount,
                    members: result.members,
                    idempotencyKey: result.idempotencyKey,
                    chargeId: result.idempotencyKey,
                  }),
                () => true,
              );
            }
            return result.admitted;
          },
        );
      }
      const chargeId = `${timestamp}-${Math.random().toString(16).slice(2)}`;
      return handleMaybePromise(
        () =>
          consumeViaGetSet(cache, key, {
            windowMs,
            max: maxCalls,
            cost: callCount,
            readOnly: options.readOnly,
            uncountRejected: options.uncountRejected,
            timestamp,
            chargeId,
          }),
        admitted => {
          if (admitted && !options.readOnly) {
            return handleMaybePromise(
              () =>
                rememberCharge({
                  cacheKey: key,
                  bucket,
                  windowMs,
                  timestamp,
                  cost: callCount,
                  chargeId,
                }),
              () => true,
            );
          }
          return admitted;
        },
      );
    };

    return handleMaybePromise(admit, admitted => (admitted ? undefined : limitedMessage));
  };

  const checkRateLimit = ((fieldName, params, options) => {
    // Queue on parsed ms (same as cache hash), not the raw window string, so
    // "1m" and "60000ms" serialize through one pending promise for get/set.
    const windowMs = parseWindowMs(options.window);
    const bucket = getBucketKey(
      fieldName,
      params.context,
      params.args,
      options.identityArgs,
      windowMs,
    );
    return enqueue(bucket, () => Promise.resolve(runCheck(fieldName, params, options)));
  }) as RateLimitLimiter;

  checkRateLimit.refund = receipt =>
    enqueue(receipt.bucket, () => refundSettledCharge(cache, useRedis, receipt));

  checkRateLimit.releasePending = async receipts => {
    try {
      await releasePendingReceipts(cache, receipts);
    } catch (error) {
      rememberUnpersistedFinalization(receipts);
      throw error;
    }
  };

  checkRateLimit.finalizePending = async receipts => {
    try {
      await finalizePendingReceipts(cache, receipts);
    } catch (error) {
      rememberUnpersistedFinalization(receipts);
      throw error;
    }
  };

  checkRateLimit.refreshPending = async receipts => {
    for (const receipt of receipts) {
      if (!receipt.pendingId || receipt.refunded || receipt.finalized) {
        continue;
      }
      await enqueue(receipt.bucket, () => refreshPendingReceipt(cache, receipt));
    }
  };

  return checkRateLimit;
}
