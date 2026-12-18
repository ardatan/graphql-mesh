import { stringInterpolator } from '@graphql-mesh/string-interpolation';
import { templateUsesParent } from './interpolation.js';
import type { RateLimitDirectiveArgs, RateLimitPredicate } from './options.js';

/**
 * Normalize `when` / `skipIf` for Mesh string interpolation.
 * Prefer unbraced Connect-style paths (`$context.isAdmin`); braced
 * `{$context.isAdmin}` still works. Bare paths without `$` wrap as `{path}`.
 */
export function normalizeRateLimitPredicateTemplate(template: string): string {
  const trimmed = template.trim();
  if (!trimmed || trimmed.includes('{')) {
    return trimmed;
  }
  if (trimmed.startsWith('$')) {
    return `{${trimmed}}`;
  }
  return `{${trimmed}}`;
}

/**
 * `when` / `skipIf` expect a boolean. Only `true` admits / skips; everything
 * else (including truthy strings/numbers) is treated as false.
 */
export function isRateLimitPredicateTrue(value: unknown): boolean {
  return value === true;
}

function evaluatePredicate(
  fn: RateLimitPredicate | undefined,
  template: string | undefined,
  context: unknown,
  fieldArgs: Record<string, unknown>,
  interpolatorData: Record<string, unknown>,
): boolean | undefined {
  if (fn) {
    return fn(context, fieldArgs) === true;
  }
  if (template != null) {
    const normalized = normalizeRateLimitPredicateTemplate(template);
    return isRateLimitPredicateTrue(stringInterpolator.parse(normalized, interpolatorData));
  }
  return undefined;
}

/** True when the rule has no `when` / `whenFn`, or the predicate is `true`. */
export function ruleMatchesWhen(
  rule: RateLimitDirectiveArgs,
  context: unknown,
  fieldArgs: Record<string, unknown>,
  interpolatorData: Record<string, unknown>,
): boolean {
  const result = evaluatePredicate(rule.whenFn, rule.when, context, fieldArgs, interpolatorData);
  return result === undefined ? true : result;
}

/** True when this matched rule should bypass limiting entirely. */
export function shouldSkipRateLimit(
  rule: RateLimitDirectiveArgs,
  context: unknown,
  fieldArgs: Record<string, unknown>,
  interpolatorData: Record<string, unknown>,
): boolean {
  const result = evaluatePredicate(
    rule.skipIfFn,
    rule.skipIf,
    context,
    fieldArgs,
    interpolatorData,
  );
  return result === true;
}

function assertFiniteNonNegativeMax(max: number, source: string): number {
  if (!Number.isFinite(max) || max < 0) {
    throw new Error(
      `Rate limit ${source} must return a finite non-negative number or null/undefined for unlimited`,
    );
  }
  return max;
}

/**
 * Resolve the numeric max for a matched rule.
 * `maxFn` returning `null` / `undefined` means unlimited (skip).
 * Finite `0` is kept (deny all); non-finite / negative values throw.
 */
export function resolveRuleMax(
  rule: RateLimitDirectiveArgs,
  context: unknown,
  fieldArgs: Record<string, unknown>,
): { max: number } | { skip: true } {
  if (rule.maxFn) {
    const resolved = rule.maxFn(context, fieldArgs);
    if (resolved == null) {
      return { skip: true };
    }
    return { max: assertFiniteNonNegativeMax(Number(resolved), 'maxFn') };
  }
  return { max: assertFiniteNonNegativeMax(Number(rule.max), 'max') };
}

/**
 * First-match rule selection for a field.
 * Rules with `when` / `whenFn` apply only when true; rules without always match.
 * A matched rule with `skipIf` / `skipIfFn` or `maxFn → null` yields no limit.
 */
export function selectRateLimitRule(
  rules: readonly RateLimitDirectiveArgs[],
  context: unknown,
  fieldArgs: Record<string, unknown>,
  interpolatorData: Record<string, unknown>,
): RateLimitDirectiveArgs | undefined {
  for (const rule of rules) {
    if (!ruleMatchesWhen(rule, context, fieldArgs, interpolatorData)) {
      continue;
    }
    if (shouldSkipRateLimit(rule, context, fieldArgs, interpolatorData)) {
      return undefined;
    }
    const max = resolveRuleMax(rule, context, fieldArgs);
    if ('skip' in max) {
      return undefined;
    }
    return { ...rule, max: max.max };
  }
  return undefined;
}

function predicateUsesParent(template: string | undefined): boolean {
  if (!template) {
    return false;
  }
  return templateUsesParent(normalizeRateLimitPredicateTemplate(template));
}

/** Templates that need the GraphQL parent object (`$this` / `this` / `root`). */
export function ruleUsesParent(rule: RateLimitDirectiveArgs): boolean {
  return (
    templateUsesParent(rule.identifier) ||
    templateUsesParent(rule.message) ||
    predicateUsesParent(rule.when) ||
    predicateUsesParent(rule.skipIf)
  );
}

export function rulesUseParent(rules: readonly RateLimitDirectiveArgs[] | undefined): boolean {
  return Boolean(rules?.some(ruleUsesParent));
}

export type NestedPreflightDecision =
  { kind: 'defer' } | { kind: 'none' } | { kind: 'limit'; rule: RateLimitDirectiveArgs };

/**
 * Decide whether a nested field can be charged in the operation preflight.
 * Walk rules in order without a GraphQL parent. Defer when an earlier `when` /
 * `skipIf`, or the matched rule's `identifier` / `message`, needs `$this`.
 * Otherwise charge (or skip) the matched context-only rule once per response path.
 */
export function decideNestedPreflight(
  rules: readonly RateLimitDirectiveArgs[],
  context: unknown,
  fieldArgs: Record<string, unknown>,
  interpolatorData: Record<string, unknown>,
): NestedPreflightDecision {
  for (const rule of rules) {
    if (predicateUsesParent(rule.when)) {
      return { kind: 'defer' };
    }
    if (!ruleMatchesWhen(rule, context, fieldArgs, interpolatorData)) {
      continue;
    }
    if (predicateUsesParent(rule.skipIf)) {
      return { kind: 'defer' };
    }
    if (shouldSkipRateLimit(rule, context, fieldArgs, interpolatorData)) {
      return { kind: 'none' };
    }
    const max = resolveRuleMax(rule, context, fieldArgs);
    if ('skip' in max) {
      return { kind: 'none' };
    }
    if (templateUsesParent(rule.identifier) || templateUsesParent(rule.message)) {
      return { kind: 'defer' };
    }
    return { kind: 'limit', rule: { ...rule, max: max.max } };
  }
  return { kind: 'none' };
}
