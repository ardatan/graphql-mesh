import type { KeyValueCache } from '@graphql-mesh/types';

/** Per-field or plugin-level identity function (Hive Gateway `identifyFn` parity). */
export type IdentifyFn<ContextType = unknown> = (
  context: ContextType,
  args: Record<string, unknown>,
) => string;

type RateLimitConfigBase = {
  type: string;
  field: string;
  max: number;
  ttl: number;
  /** Client-facing Mesh template. Select explicit safe fields, not secret headers. */
  message?: string;
};

/**
 * Field rate-limit config. `identifier`, `identifyFn`, and `identityArgs` are mutually exclusive
 * (same shape as Hive Gateway `rateLimiting` field entries). Omit all three to use the default
 * viewer identity (auth / IP / host).
 */
export type RateLimitConfig = RateLimitConfigBase &
  (
    | {
        /** Mesh template for the whole bucket key, including viewer identity when needed. */
        identifier: string;
        identifyFn?: never;
        identityArgs?: never;
      }
    | {
        /**
         * Per-field identity function. Called with the execution context and resolved field
         * arguments (Hive Gateway `identifyFn` parity).
         */
        identifyFn: IdentifyFn;
        identifier?: never;
        identityArgs?: never;
      }
    | {
        /**
         * Field argument names included in the bucket key (Hive Gateway / `@rateLimit(identityArgs)`
         * parity). Combined with the default viewer identity.
         */
        identityArgs: readonly string[];
        identifier?: never;
        identifyFn?: never;
      }
    | {
        identifier?: undefined;
        identifyFn?: undefined;
        identityArgs?: undefined;
      }
  );

export interface RateLimitPluginOptions {
  config?: RateLimitConfig[];
  cache: KeyValueCache;
}

/** Args accepted from `@rateLimit` / programmatic field config after Mesh adaptation. */
export type RateLimitDirectiveArgs = {
  message?: string;
  window?: string;
  max?: number;
  identityArgs?: readonly string[];
  arrayLengthField?: string;
  readOnly?: boolean;
  uncountRejected?: boolean;
  identifier?: string;
  identifyFn?: IdentifyFn;
};
