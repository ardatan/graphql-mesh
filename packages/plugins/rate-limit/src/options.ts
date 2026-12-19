import type { KeyValueCache } from '@graphql-mesh/types';

/** Per-field or plugin-level identity function (Hive Gateway `identifyFn` parity). */
export type IdentifyFn<ContextType = unknown> = (
  context: ContextType,
  args: Record<string, unknown>,
) => string;

/** Predicate for `when` / `skipIf` (programmatic config). */
export type RateLimitPredicate<ContextType = unknown> = (
  context: ContextType,
  args: Record<string, unknown>,
) => boolean;

/**
 * Dynamic max for a matched rule. Return `null` / `undefined` to skip limiting
 * (unlimited for this request).
 */
export type RateLimitMaxFn<ContextType = unknown> = (
  context: ContextType,
  args: Record<string, unknown>,
) => number | null | undefined;

type RateLimitConfigBase = {
  type: string;
  field: string;
  max: number;
  ttl: number;
  /** Client-facing Mesh template. Select explicit safe fields, not secret headers. */
  message?: string;
  /**
   * Boolean predicate path or Mesh template. Prefer an unbraced boolean derived
   * from the Generic Auth user `@requiresScopes` reads, such as
   * `$context.currentUser.admin`. Braced `{$context.currentUser.admin}` also works.
   * `$context.currentUser.scope` is a string or list and never matches. Rule applies
   * only when the value is exactly `true`. First matching rule wins; omit for
   * an unconditional fallback.
   */
  when?: string;
  /** Programmatic `when` (takes precedence over `when` template when both are set). */
  whenFn?: RateLimitPredicate;
  /**
   * Boolean predicate path or Mesh template. Prefer unbraced
   * `$context.currentUser.admin` after mapping scopes from the same user
   * `@requiresScopes` reads. After the rule matches, skip limiting when the value
   * is exactly `true` (e.g. admin bypass). Does not fall through to later rules.
   */
  skipIf?: string;
  /** Programmatic `skipIf` (takes precedence over `skipIf` template when both are set). */
  skipIfFn?: RateLimitPredicate;
  /**
   * Dynamic max for this rule. Return `null` / `undefined` for unlimited.
   * When set, overrides static `max`.
   */
  maxFn?: RateLimitMaxFn;
  /** Count a list argument as that many calls. Dotted paths such as `input.ids` work. */
  arrayLengthField?: string;
};

/**
 * Field rate-limit config. `identifier`, `identifyFn`, and `identityArgs` are mutually exclusive
 * (same shape as Hive Gateway `rateLimiting` field entries). Omit all three to use the default
 * viewer identity (auth / IP / host).
 *
 * Multiple entries may target the same `type`+`field` when they use `when` / `whenFn` (first
 * match wins). At most one unconditional (no `when` / `whenFn`) entry is allowed per field.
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
  when?: string;
  whenFn?: RateLimitPredicate;
  skipIf?: string;
  skipIfFn?: RateLimitPredicate;
  maxFn?: RateLimitMaxFn;
};
