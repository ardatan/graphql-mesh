import { isAbstractType, isObjectType, isTypeSubTypeOf, type GraphQLSchema } from 'graphql';
import type { AncestorTypeGuard } from '../types.js';
import { readRuntimeTypename } from './runtimeTypename.js';

/**
 * Additional guard from enclosing fragment type conditions
 * (`... on ProductEvent { ... on Event { author } }`). Every listed type must
 * be satisfied by the runtime object's concrete `__typename`.
 */
export function parentMatchesTypeGuard(
  parent: Record<string, any>,
  parentTypeGuard: readonly string[] | undefined,
  schema: GraphQLSchema,
): boolean {
  if (!parentTypeGuard?.length) {
    return true;
  }
  const tn = readRuntimeTypename(parent);
  if (typeof tn !== 'string') {
    return false;
  }
  const runtime = schema.getType(tn);
  if (!isObjectType(runtime)) {
    return false;
  }
  for (const condName of parentTypeGuard) {
    const condType = schema.getType(condName);
    if (
      condType == null ||
      !(isObjectType(condType) || isAbstractType(condType)) ||
      !isTypeSubTypeOf(schema, runtime, condType)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Verify fragment type conditions inherited from ancestor depths along a node's
 * flatten path (e.g. `... on ProductEvent { details { author { name } } }`),
 * checking each guard against `ancestors[guard.depth]` from
 * `collectEntitiesWithAncestorsAtPath`.
 */
export function ancestorsMatchTypeGuards(
  ancestors: readonly object[],
  ancestorTypeGuards: readonly AncestorTypeGuard[] | undefined,
  schema: GraphQLSchema,
): boolean {
  if (!ancestorTypeGuards?.length) {
    return true;
  }
  for (const guard of ancestorTypeGuards) {
    const ancestor = ancestors[guard.depth];
    if (
      ancestor == null ||
      typeof ancestor !== 'object' ||
      !parentMatchesTypeGuard(ancestor as Record<string, any>, guard.types, schema)
    ) {
      return false;
    }
  }
  return true;
}

export function parentAndAncestorsMatchTypeGuards(
  parent: Record<string, any>,
  ancestors: readonly object[],
  parentTypeGuard: readonly string[] | undefined,
  ancestorTypeGuards: readonly AncestorTypeGuard[] | undefined,
  schema: GraphQLSchema,
): boolean {
  return (
    parentMatchesTypeGuard(parent, parentTypeGuard, schema) &&
    ancestorsMatchTypeGuards(ancestors, ancestorTypeGuards, schema)
  );
}
