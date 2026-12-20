import { stringInterpolator } from '@graphql-mesh/string-interpolation';
import { templateArgumentNames, templateUsesArgs, templateUsesParent } from './interpolation.js';
import type { RateLimitDirectiveArgs, RateLimitPredicate } from './options.js';

/**
 * Normalize `when` / `skipIf` for Mesh string interpolation.
 * Prefer unbraced Connect-style paths (`$context.currentUser.admin`); braced
 * `{$context.currentUser.admin}` still works. Bare paths without `$` wrap as `{path}`.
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
  // Directive SDL leaves `max` optional; omit → same default as the limiter (5).
  if (rule.max == null) {
    return { max: 5 };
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
  // Match evaluatePredicate precedence: Fn wins, so ignore the unused template.
  const whenNeedsParent = rule.whenFn ? false : predicateUsesParent(rule.when);
  const skipIfNeedsParent = rule.skipIfFn ? false : predicateUsesParent(rule.skipIf);
  return (
    templateUsesParent(rule.identifier) ||
    templateUsesParent(rule.message) ||
    whenNeedsParent ||
    skipIfNeedsParent
  );
}

export function rulesUseParent(rules: readonly RateLimitDirectiveArgs[] | undefined): boolean {
  return Boolean(rules?.some(ruleUsesParent));
}

function predicateUsesArgs(template: string | undefined): boolean {
  if (!template) {
    return false;
  }
  return templateUsesArgs(normalizeRateLimitPredicateTemplate(template));
}

/** True when the matched policy can change with coerced field arguments. */
export function ruleReadsArguments(rule: RateLimitDirectiveArgs): boolean {
  // Match evaluatePredicate precedence: Fn wins, so ignore the unused template.
  const whenNeedsArgs = rule.whenFn ? true : predicateUsesArgs(rule.when);
  const skipIfNeedsArgs = rule.skipIfFn ? true : predicateUsesArgs(rule.skipIf);
  return Boolean(
    rule.maxFn ||
    rule.identifyFn ||
    rule.arrayLengthField ||
    (rule.identityArgs && rule.identityArgs.length > 0) ||
    templateUsesArgs(rule.identifier) ||
    templateUsesArgs(rule.message) ||
    whenNeedsArgs ||
    skipIfNeedsArgs,
  );
}

export function rulesReadArguments(rules: readonly RateLimitDirectiveArgs[] | undefined): boolean {
  return Boolean(rules?.some(ruleReadsArguments));
}

/**
 * True when an interface rule must wait for concrete argument defaults.
 * A request that already supplies every argument the static rule reads can
 * use those values during preflight. Functions can read any argument, so
 * they still defer.
 */
export function rulesNeedConcreteArgumentDefaults(
  rules: readonly RateLimitDirectiveArgs[] | undefined,
  supplied: ReadonlySet<string>,
): boolean {
  if (!rules) {
    return false;
  }
  for (const rule of rules) {
    if (!ruleReadsArguments(rule)) {
      continue;
    }
    if (rule.whenFn || rule.skipIfFn || rule.maxFn || rule.identifyFn) {
      return true;
    }
    const names = new Set<string>(rule.identityArgs ?? []);
    if (rule.arrayLengthField) {
      names.add(rule.arrayLengthField.split('.')[0]!);
    }
    for (const template of [rule.identifier, rule.message, rule.when, rule.skipIf]) {
      const templateNames = templateArgumentNames(template);
      if (!templateNames) {
        return true;
      }
      for (const name of templateNames) {
        names.add(name);
      }
    }
    for (const name of names) {
      if (!supplied.has(name)) {
        return true;
      }
    }
  }
  return false;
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
    if (!rule.whenFn && predicateUsesParent(rule.when)) {
      return { kind: 'defer' };
    }
    if (!ruleMatchesWhen(rule, context, fieldArgs, interpolatorData)) {
      continue;
    }
    if (!rule.skipIfFn && predicateUsesParent(rule.skipIf)) {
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
