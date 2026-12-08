import { Store, type Identity } from '@envelop/rate-limiter';
import {
  getFieldIdentity,
  getGraphQLRateLimiter,
} from '@envelop/rate-limiter/get-graphql-rate-limiter';
import type { KeyValueCache } from '@graphql-mesh/types';

class RateLimitMeshStore extends Store {
  constructor(private cache: KeyValueCache) {
    super();
  }

  private async getCacheKey(identity: Identity): Promise<string> {
    const bytes = new TextEncoder().encode(
      JSON.stringify([identity.contextIdentity, identity.fieldIdentity]),
    );
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const hash = Array.from(new Uint8Array(digest), byte =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
    return `rate-limit:sha256:${hash}`;
  }

  async getForIdentity(identity: Identity): Promise<number[]> {
    return (await this.cache.get(await this.getCacheKey(identity))) || [];
  }

  async setForIdentity(identity: Identity, timestamps: number[], windowMs: number) {
    await this.cache.set(await this.getCacheKey(identity), timestamps, { ttl: windowMs / 1000 });
  }
}

export function getBucketKey(
  fieldName: string,
  identifier: string,
  args: Record<string, unknown>,
  identityArgs?: readonly string[] | null,
) {
  return JSON.stringify([identifier, getFieldIdentity(fieldName, identityArgs ?? [], args)]);
}

export function createRateLimiter(cache: KeyValueCache) {
  const rateLimiterFn = getGraphQLRateLimiter({
    identifyContext: identity => identity,
    store: new RateLimitMeshStore(cache),
  });
  const pendingBuckets = new Map<string, Promise<string | undefined>>();
  const checkRateLimit: typeof rateLimiterFn = (fieldName, params, options) => {
    const bucket = getBucketKey(fieldName, params.context, params.args, options.identityArgs);
    const previous = pendingBuckets.get(bucket) ?? Promise.resolve(undefined);
    const current = previous
      .catch(() => undefined)
      .then(() => rateLimiterFn(fieldName, params, options));
    pendingBuckets.set(bucket, current);
    return current.finally(() => {
      if (pendingBuckets.get(bucket) === current) {
        pendingBuckets.delete(bucket);
      }
    });
  };
  return checkRateLimit;
}
