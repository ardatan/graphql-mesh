import { stringInterpolator } from '@graphql-mesh/string-interpolation';
import { templateUsesParent } from './interpolation.js';
import type { RateLimitDirectiveArgs, RateLimitPredicate } from './options.js';

/**
 * Truthiness for Mesh template results and predicate returns.
 * Whole-template interpolations keep booleans/numbers; string forms treat
 * empty / false / 0 / no / null / undefined as falsy.
 */
export function isTruthyRateLimitValue(value: unknown): boolean {
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    return value !== 0 && !Number.isNaN(value);
  }
  if (typeof value === 'bigint') {
    return value !== 0n;
  }
  if (value == null) {
    return false;
  }
  const normalized = String(value).trim().toLowerCase();
  return !(
    normalized === '' ||
    normalized === 'false' ||
    normalized === '0' ||
    normalized === 'no' ||
    normalized === 'null' ||
    normalized === 'undefined'
  );
}

function evaluatePredicate(
  fn: RateLimitPredicate | undefined,
  template: string | undefined,
  context: unknown,
  fieldArgs: Record<string, unknown>,
  interpolatorData: Record<string, unknown>,
): boolean | undefined {
  if (fn) {
    return Boolean(fn(context, fieldArgs));
  }
  if (template != null) {
    return isTruthyRateLimitValue(stringInterpolator.parse(template, interpolatorData));
  }
  return undefined;
}

/** True when the rule has no `when` / `whenFn`, or the predicate is truthy. */
export function ruleMatchesWhen(
  rule: RateLimitDirectiveArgs,
  context: unknown,
  fieldArgs: Record<string, unknown>,
  interpolatorData: Record<string, unknown>,
): boolean {
  const result = evaluatePredicate(
    rule.whenFn,
    rule.when,
    context,
    fieldArgs,
    interpolatorData,
  );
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

/**
 * Resolve the numeric max for a matched rule.
 * `maxFn` returning `null` / `undefined` means unlimited (skip).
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
    return { max: Number(resolved) };
  }
  return { max: Number(rule.max) };
}

/**
 * First-match rule selection for a field.
 * Rules with `when` / `whenFn` apply only when truthy; rules without always match.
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

/** Templates that need the GraphQL parent object (`$this` / `this` / `root`). */
export function ruleUsesParent(rule: RateLimitDirectiveArgs): boolean {
  return (
    templateUsesParent(rule.identifier) ||
    templateUsesParent(rule.message) ||
    templateUsesParent(rule.when) ||
    templateUsesParent(rule.skipIf)
  );
}

export function rulesUseParent(rules: readonly RateLimitDirectiveArgs[] | undefined): boolean {
  return Boolean(rules?.some(ruleUsesParent));
}
