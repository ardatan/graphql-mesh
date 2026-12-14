import {
  isAbstractType,
  isInterfaceType,
  isObjectType,
  Kind,
  type DirectiveNode,
  type GraphQLSchema,
} from 'graphql';
import type { QueryPlanBuildNode } from '../../types.js';

export function isUnconditionallyOmittedByDirectives(
  directives: readonly DirectiveNode[] | undefined,
): boolean {
  for (const dir of directives ?? []) {
    const arg = dir.arguments?.find(a => a.name.value === 'if');
    if (!arg || arg.value.kind !== Kind.BOOLEAN) {
      continue;
    }
    if (dir.name.value === 'skip' && arg.value.value === true) {
      return true;
    }
    if (dir.name.value === 'include' && arg.value.value === false) {
      return true;
    }
  }
  return false;
}

export function localFieldNodeParentTypeName(node: QueryPlanBuildNode): string | undefined {
  if (node.kind === 'IslandNode' || node.kind === 'FetchNode') {
    return node.parentTypeName;
  }
  return undefined;
}

/** True when `a` and `b` can describe the same concrete runtime parent object. */
export function parentTypeNamesCanShareRuntimeParent(
  schema: GraphQLSchema,
  a: string | undefined,
  b: string | undefined,
): boolean {
  if (!a || !b || a === b) {
    return true;
  }
  const ta = schema.getType(a);
  const tb = schema.getType(b);
  if (!ta || !tb) {
    return false;
  }
  // Object implements interface / is a union member of the abstract.
  if (isObjectType(ta) && isAbstractType(tb)) {
    return schema.isSubType(tb, ta);
  }
  if (isAbstractType(ta) && isObjectType(tb)) {
    return schema.isSubType(ta, tb);
  }
  // Partially overlapping interfaces (Alpha∩Beta = Shared) must stay separate:
  // merging into one node that keeps only the first interface's
  // parentTypeName would skip parents that only implement the dropped interface.
  // Union↔union / union↔interface: keep separate (no full subtype coverage).
  if (isInterfaceType(ta) && isInterfaceType(tb)) {
    return schema.isSubType(ta, tb) || schema.isSubType(tb, ta);
  }
  return false;
}

/**
 * Prefer the more general parent type when merging overlapping nodes so
 * concrete parents still match (e.g. keep `Node` over `Book`).
 */
export function preferParentTypeName(
  schema: GraphQLSchema,
  a: string | undefined,
  b: string | undefined,
): string | undefined {
  if (!a) {
    return b;
  }
  if (!b || a === b) {
    return a;
  }
  const ta = schema.getType(a);
  const tb = schema.getType(b);
  if (ta && tb && isAbstractType(ta) && isObjectType(tb) && schema.isSubType(ta, tb)) {
    return a;
  }
  if (ta && tb && isAbstractType(tb) && isObjectType(ta) && schema.isSubType(tb, ta)) {
    return b;
  }
  // Interface↔interface: keep the covering (wider) interface regardless of
  // input order so Narrow-first merges do not drop Base-only parents.
  if (ta && tb && isInterfaceType(ta) && isInterfaceType(tb)) {
    if (schema.isSubType(ta, tb)) {
      return a;
    }
    if (schema.isSubType(tb, ta)) {
      return b;
    }
  }
  return a;
}
