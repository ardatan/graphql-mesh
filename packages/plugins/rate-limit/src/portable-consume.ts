import type { KeyValueCache } from '@graphql-mesh/types';
import { handleMaybePromise, type MaybePromise } from '@whatwg-node/promise-helpers';

export function refundCacheKey(key: string): string {
  return `${key}:refunds`;
}

export type BucketEntry = number | { t: number; id: string };
export type RefundEntry = number | { t: number; id: string };

function entryStamp(entry: BucketEntry | RefundEntry): number {
  return typeof entry === 'number' ? entry : entry.t;
}

export function entryId(entry: BucketEntry | RefundEntry): string | undefined {
  return typeof entry === 'number' ? undefined : entry.id;
}

function applyRefundTombstones(entries: BucketEntry[], tombstones: RefundEntry[]): BucketEntry[] {
  const remaining = [...tombstones];
  return entries.filter(entry => {
    const id = entryId(entry);
    const index = remaining.findIndex(tombstone => {
      const tombstoneId = entryId(tombstone);
      if (id && tombstoneId) {
        return id === tombstoneId;
      }
      return entryStamp(tombstone) === entryStamp(entry);
    });
    if (index === -1) {
      return true;
    }
    remaining.splice(index, 1);
    return false;
  });
}

function refundWasApplied(tombstone: RefundEntry, applied: RefundEntry[]): boolean {
  const id = entryId(tombstone);
  return applied.some(entry => {
    const appliedId = entryId(entry);
    if (id && appliedId) {
      return id === appliedId;
    }
    return entryStamp(entry) === entryStamp(tombstone);
  });
}

/** Portable admit via KeyValueCache get/set timestamp arrays. */
export function consumeViaGetSet(
  cache: KeyValueCache,
  key: string,
  options: {
    windowMs: number;
    max: number;
    cost: number;
    readOnly?: boolean;
    uncountRejected?: boolean;
    timestamp: number;
    chargeId: string;
  },
): MaybePromise<boolean> {
  return handleMaybePromise(
    () => cache.get(key) as MaybePromise<BucketEntry[] | undefined>,
    accessTimestamps =>
      handleMaybePromise(
        () => cache.get(refundCacheKey(key)) as MaybePromise<RefundEntry[] | undefined>,
        tombstones => {
          const activeRefunds = (tombstones ?? []).filter(
            stamp => entryStamp(stamp) + options.windowMs > options.timestamp,
          );
          const live = (accessTimestamps ?? []).filter(
            entry => entryStamp(entry) + options.windowMs > options.timestamp,
          );
          const filtered = applyRefundTombstones(live, activeRefunds);
          const limitReached = filtered.length + options.cost > options.max;
          const toStore = [
            ...filtered,
            ...(!options.uncountRejected || !limitReached
              ? Array.from({ length: options.cost }, () => ({
                  t: options.timestamp,
                  id: options.chargeId,
                }))
              : []),
          ];
          return handleMaybePromise(
            () =>
              options.readOnly
                ? undefined
                : cache.set(key, toStore, { ttl: options.windowMs / 1000 }),
            () =>
              handleMaybePromise(
                () => {
                  if (options.readOnly || activeRefunds.length === 0) {
                    return undefined;
                  }
                  // Remove only the tombstones this write applied. A peer
                  // refund that landed after the read must stay recorded.
                  return handleMaybePromise(
                    () => cache.get(refundCacheKey(key)) as MaybePromise<RefundEntry[] | undefined>,
                    latest => {
                      const kept = (latest ?? []).filter(
                        stamp =>
                          entryStamp(stamp) + options.windowMs > options.timestamp &&
                          !refundWasApplied(stamp, activeRefunds),
                      );
                      return cache.set(refundCacheKey(key), kept, {
                        ttl: options.windowMs / 1000,
                      });
                    },
                  );
                },
                () => !limitReached,
              ),
          );
        },
      ),
  );
}
