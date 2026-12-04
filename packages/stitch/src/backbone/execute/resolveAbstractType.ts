import {
  isObjectType,
  type GraphQLAbstractType,
  type GraphQLObjectType,
  type GraphQLResolveInfo,
  type GraphQLSchema,
} from 'graphql';
import { handleMaybePromise, isPromise, type MaybePromise } from '@whatwg-node/promise-helpers';

function toConcreteSubType(
  schema: GraphQLSchema,
  abstractType: GraphQLAbstractType,
  resolved: unknown,
): GraphQLObjectType | undefined {
  const candidate =
    typeof resolved === 'string'
      ? schema.getType(resolved)
      : isObjectType(resolved)
        ? (schema.getType(resolved.name) ?? resolved)
        : undefined;
  return isObjectType(candidate) && schema.isSubType(abstractType, candidate)
    ? candidate
    : undefined;
}

/**
 * Resolve the concrete object type for an abstract value via `__typename`,
 * `abstractType.resolveType`, or `possibleType.isTypeOf` (matching GraphQL
 * abstract-value completion order, staying synchronous when resolvers are sync).
 */
export function resolveAbstractObjectType(
  schema: GraphQLSchema,
  abstractType: GraphQLAbstractType,
  value: Record<string, unknown>,
  context: unknown,
  info: GraphQLResolveInfo,
): MaybePromise<GraphQLObjectType | undefined> {
  if (typeof value.__typename === 'string') {
    return toConcreteSubType(schema, abstractType, value.__typename);
  }
  if (typeof abstractType.resolveType === 'function') {
    return handleMaybePromise(
      () => abstractType.resolveType!(value, context, info, abstractType),
      resolved => toConcreteSubType(schema, abstractType, resolved),
    );
  }
  const possibleTypes = schema.getPossibleTypes(abstractType);
  const tryFrom = (index: number): MaybePromise<GraphQLObjectType | undefined> => {
    for (let i = index; i < possibleTypes.length; i++) {
      const candidate = possibleTypes[i]!;
      if (typeof candidate.isTypeOf !== 'function') {
        continue;
      }
      const matched = candidate.isTypeOf(value, context, info);
      if (isPromise(matched)) {
        return matched.then(ok => (ok ? candidate : tryFrom(i + 1)));
      }
      if (matched) {
        return candidate;
      }
    }
    return undefined;
  };
  return tryFrom(0);
}

/**
 * Synchronous variant for result projection when a value still lacks
 * `__typename`. Ignores async `resolveType` / `isTypeOf` results (subscription
 * event stamping already resolves async type resolvers beforehand).
 */
export function resolveAbstractObjectTypeSync(
  schema: GraphQLSchema,
  abstractType: GraphQLAbstractType,
  value: Record<string, unknown>,
  context: unknown,
  info: GraphQLResolveInfo,
): GraphQLObjectType | undefined {
  if (typeof value.__typename === 'string') {
    return toConcreteSubType(schema, abstractType, value.__typename);
  }
  if (typeof abstractType.resolveType === 'function') {
    const resolved = abstractType.resolveType(value, context, info, abstractType);
    return isPromise(resolved) ? undefined : toConcreteSubType(schema, abstractType, resolved);
  }
  for (const candidate of schema.getPossibleTypes(abstractType)) {
    if (typeof candidate.isTypeOf !== 'function') {
      continue;
    }
    const matched = candidate.isTypeOf(value, context, info);
    if (!isPromise(matched) && matched) {
      return candidate;
    }
  }
  return undefined;
}
