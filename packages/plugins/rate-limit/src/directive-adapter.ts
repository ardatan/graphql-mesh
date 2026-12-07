import type { GraphQLField, GraphQLNamedOutputType, GraphQLSchema } from 'graphql';
import picomatch from 'picomatch';
import { getDirectiveExtensions, memoize3 } from '@graphql-tools/utils';
import type { RateLimitConfig, RateLimitDirectiveArgs } from './options.js';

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
    ): RateLimitDirectiveArgs | undefined => {
      const matches = fieldConfigs.filter(
        config => config.matchesType(type.name) && config.matchesField(field.name),
      );
      if (matches.length > 1) {
        throw new Error(
          `Config error: field '${type.name}.${field.name}' has multiple matching configuration`,
        );
      }
      const directive = getDirectiveExtensions(field, schema).rateLimit?.[0];
      if (directive && matches.length) {
        throw new Error(
          `Config error: field '${type.name}.${field.name}' has both a configuration and a directive`,
        );
      }
      return directive || matches[0];
    },
  );
}
