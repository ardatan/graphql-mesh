import {
  isAbstractType,
  isObjectType,
  isTypeSubTypeOf,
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

/** Observe a promise so a later rejection is not an unhandled rejection. */
function observeRejection(value: unknown): void {
  if (isPromise(value)) {
    void value.then(undefined, () => undefined);
  }
}

/**
 * Resolve the concrete object type for an abstract value via `__typename`,
 * `abstractType.resolveType`, or `possibleType.isTypeOf` (matching GraphQL
 * abstract-value completion order, staying synchronous when resolvers are sync).
 *
 * Synchronous `isTypeOf` matches win without waiting on earlier pending
 * predicates (graphql-js parity). Pending predicates stay observed so their
 * rejections cannot become unhandled.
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
  const pending: Array<{
    candidate: GraphQLObjectType;
    promise: PromiseLike<unknown>;
  }> = [];
  for (const candidate of possibleTypes) {
    if (typeof candidate.isTypeOf !== 'function') {
      continue;
    }
    const matched = candidate.isTypeOf(value, context, info);
    if (isPromise(matched)) {
      // Observe immediately so a later sync match (or an earlier pending settle)
      // cannot leave this rejection unhandled before settlePending attaches.
      observeRejection(matched);
      pending.push({ candidate, promise: matched });
      continue;
    }
    if (matched) {
      for (const entry of pending) {
        observeRejection(entry.promise);
      }
      return candidate;
    }
  }
  if (!pending.length) {
    return undefined;
  }
  const settlePending = (index: number): MaybePromise<GraphQLObjectType | undefined> => {
    if (index >= pending.length) {
      return undefined;
    }
    const { candidate, promise } = pending[index]!;
    return handleMaybePromise(
      () => promise,
      ok => {
        if (ok) {
          for (let j = index + 1; j < pending.length; j++) {
            observeRejection(pending[j]!.promise);
          }
          return candidate;
        }
        return settlePending(index + 1);
      },
      err => {
        // Preserve rejection propagation when there is no synchronous match
        // (previous behavior). Observe remaining pending predicates first.
        for (let j = index + 1; j < pending.length; j++) {
          observeRejection(pending[j]!.promise);
        }
        throw err;
      },
    );
  };
  return settlePending(0);
}

/**
 * Synchronous variant for result projection when a value still lacks
 * `__typename`. Prefers sync `resolveType`, then sync `isTypeOf`. Async
 * resolvers are observed and ignored so their rejections cannot crash Node;
 * callers that need async resolution must stamp via
 * {@link resolveAbstractObjectType} before projection.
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
    if (isPromise(resolved)) {
      observeRejection(resolved);
    } else {
      const concrete = toConcreteSubType(schema, abstractType, resolved);
      if (concrete != null) {
        return concrete;
      }
    }
  }
  for (const candidate of schema.getPossibleTypes(abstractType)) {
    if (typeof candidate.isTypeOf !== 'function') {
      continue;
    }
    const matched = candidate.isTypeOf(value, context, info);
    if (isPromise(matched)) {
      observeRejection(matched);
      continue;
    }
    if (matched) {
      return candidate;
    }
  }
  return undefined;
}

/** True when every abstract guard type is satisfied by `concreteType`. */
export function concreteSatisfiesTypeGuard(
  schema: GraphQLSchema,
  concreteType: GraphQLObjectType,
  guard: readonly string[] | undefined,
): boolean {
  if (!guard?.length) {
    return true;
  }
  for (const condName of guard) {
    if (condName === concreteType.name) {
      continue;
    }
    const condType = schema.getType(condName);
    if (
      condType == null ||
      !(isObjectType(condType) || isAbstractType(condType)) ||
      !isTypeSubTypeOf(schema, concreteType, condType)
    ) {
      return false;
    }
  }
  return true;
}
