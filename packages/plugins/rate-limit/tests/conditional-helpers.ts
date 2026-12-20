import type InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { hashSHA256 } from '@graphql-mesh/hash-sha256';

export async function rateLimitCacheKey(identifier: string, fieldName: string, windowMs = 60_000) {
  const hash = await hashSHA256(JSON.stringify([identifier, fieldName, windowMs]));
  return `rate-limit:sha256:{${hash}}`;
}

function bucketStamp(entry: number | { t: number; id?: string }): number {
  return typeof entry === 'number' ? entry : entry.t;
}

function bucketId(entry: number | { t: number; id?: string }): string | undefined {
  return typeof entry === 'number' ? undefined : entry.id;
}

export async function effectiveBucket(cache: InMemoryLRUCache, key: string) {
  const stamps =
    ((await cache.get(key)) as Array<number | { t: number; id?: string }> | undefined) ?? [];
  const refunds =
    ((await cache.get(`${key}:refunds`)) as
      Array<number | { t: number; id?: string }> | undefined) ?? [];
  const remaining = [...refunds];
  return stamps
    .filter(stamp => {
      const id = bucketId(stamp);
      const index = remaining.findIndex(refund => {
        const refundId = bucketId(refund);
        if (id && refundId) {
          return id === refundId;
        }
        return bucketStamp(refund) === bucketStamp(stamp);
      });
      if (index === -1) {
        return true;
      }
      remaining.splice(index, 1);
      return false;
    })
    .map(bucketStamp);
}
