import {
  isAbstractType,
  isObjectType,
  Kind,
  type GraphQLSchema,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import type { StitchingInfo } from '@graphql-tools/delegate';

/**
 * Field names covered by a `@provides` selection set.
 *
 * - `forTypeName` omitted: only unconditional fields (e.g. `categories { id }`).
 * - `forTypeName` set: also fields under `... on forTypeName` (e.g. media
 *   provides `... on Book { title }` -> title when partitioning Book).
 * - When `forTypeName` is abstract and `schema` is set: also fields under
 *   concrete possible-type arms (`Media` matches `... on Book` / `Magazine`).
 */
export function fieldNamesFromProvidesSelectionSet(
  provided: SelectionSetNode,
  forTypeName?: string,
  schema?: GraphQLSchema,
): Set<string> {
  const parentType =
    forTypeName != null && schema != null ? schema.getType(forTypeName) : undefined;
  const typeMatches = (activeType: string | null): boolean => {
    if (forTypeName == null) {
      return activeType == null;
    }
    if (activeType == null || activeType === forTypeName) {
      return true;
    }
    if (parentType == null || !isAbstractType(parentType) || schema == null) {
      return false;
    }
    const concrete = schema.getType(activeType);
    return isObjectType(concrete)
      ? schema.getPossibleTypes(parentType).some(pt => pt === concrete)
      : false;
  };
  const names = new Set<string>();
  const visit = (selections: readonly SelectionNode[], activeType: string | null) => {
    for (const sel of selections) {
      if (sel.kind === Kind.FIELD) {
        if (typeMatches(activeType)) {
          names.add(sel.name.value);
        }
      } else if (sel.kind === Kind.INLINE_FRAGMENT) {
        visit(sel.selectionSet.selections, sel.typeCondition?.name.value ?? activeType);
      }
    }
  };
  visit(provided.selections, null);
  return names;
}

/**
 * Entity-keyed merge info (has @key / entryPoints). Value types that are only
 * `@shareable` across subgraphs must not re-expand path candidates — that would
 * wrongly strip exclusives on simple `partial-union`.
 */
export function isEntityMergedType(
  merged: StitchingInfo['mergedTypes'][string] | undefined,
): boolean {
  if (merged == null) {
    return false;
  }
  return (merged.selectionSets?.size ?? 0) > 0 || (merged.entryPointSelectionSets?.size ?? 0) > 0;
}
