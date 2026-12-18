import type { GraphQLField, GraphQLNamedOutputType, GraphQLSchema } from 'graphql';
import picomatch from 'picomatch';
import { getDirectiveExtensions, memoize3 } from '@graphql-tools/utils';
import type { RateLimitConfig, RateLimitDirectiveArgs } from './options.js';

function hasWhen(rule: Pick<RateLimitDirectiveArgs, 'when' | 'whenFn'>): boolean {
  return rule.when != null || rule.whenFn != null;
}

function assertAtMostOneUnconditional(
  fieldLabel: string,
  rules: readonly RateLimitDirectiveArgs[],
): void {
  const unconditional = rules.filter(rule => !hasWhen(rule));
  if (unconditional.length > 1) {
    throw new Error(
      `Config error: field '${fieldLabel}' has multiple unconditional rate-limit rules; ` +
        `use when/whenFn for role-specific rules and at most one fallback`,
    );
  }
}

export function createRateLimitConfigGetter(config: RateLimitConfig[]) {
  const fieldConfigs = config.map(({ type, field, ttl, ...options }) => ({
    ...options,
    window: `${ttl}ms`,
    matchesType: picomatch(type),
    matchesField: picomatch(field),
  }));
  return memoize3(
    (
      schema: GraphQLSchema,
      type: GraphQLNamedOutputType,
      field: GraphQLField<any, any>,
    ): RateLimitDirectiveArgs[] | undefined => {
      const matches = fieldConfigs.filter(
        entry => entry.matchesType(type.name) && entry.matchesField(field.name),
      );
      const directives = getDirectiveExtensions(field, schema).rateLimit ?? [];
      if (directives.length && matches.length) {
        throw new Error(
          `Config error: field '${type.name}.${field.name}' has both a configuration and a directive`,
        );
      }
      const rules: RateLimitDirectiveArgs[] = directives.length
        ? (directives as RateLimitDirectiveArgs[])
        : matches.map(({ matchesType: _t, matchesField: _f, ...rule }) => rule);
      if (!rules.length) {
        return undefined;
      }
      assertAtMostOneUnconditional(`${type.name}.${field.name}`, rules);
      return rules;
    },
  );
}
