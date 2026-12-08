import type { GraphQLRateLimitDirectiveArgs } from '@envelop/rate-limiter';
import type { KeyValueCache } from '@graphql-mesh/types';

export interface RateLimitConfig {
  type: string;
  field: string;
  max: number;
  ttl: number;
  /** Mesh template for the whole bucket key, including viewer identity when needed. */
  identifier?: string;
  /** Client-facing Mesh template. Select explicit safe fields, not secret headers. */
  message?: string;
}

export interface RateLimitPluginOptions {
  config?: RateLimitConfig[];
  cache: KeyValueCache;
}

export type RateLimitDirectiveArgs = GraphQLRateLimitDirectiveArgs & { identifier?: string };
