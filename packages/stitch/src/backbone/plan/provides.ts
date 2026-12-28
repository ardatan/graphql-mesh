import {
  doTypesOverlap,
  isCompositeType,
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
/**
 * Whether an active fragment type condition matches a `@provides` walk scoped
 * to `forTypeName` (omitted = unconditional only; exact match; or, when
 * `schema` is set, any overlap of the two types). `... on Book` matches `Media`
 * that has `Book`, and `... on Item` matches `Book` that implements `Item`.
 */
export function providesTypeConditionMatches(
  activeType: string | null,
  forTypeName: string | undefined,
  schema?: GraphQLSchema,
): boolean {
  if (forTypeName == null) {
    return activeType == null;
  }
  if (activeType == null || activeType === forTypeName) {
    return true;
  }
  if (schema == null) {
    return false;
  }
  const forType = schema.getType(forTypeName);
  const conditionType = schema.getType(activeType);
  return (
    isCompositeType(forType) &&
    isCompositeType(conditionType) &&
    doTypesOverlap(schema, forType, conditionType)
  );
}

export function fieldNamesFromProvidesSelectionSet(
  provided: SelectionSetNode,
  forTypeName?: string,
  schema?: GraphQLSchema,
): Set<string> {
  const names = new Set<string>();
  const visit = (selections: readonly SelectionNode[], activeType: string | null) => {
    for (const sel of selections) {
      if (sel.kind === Kind.FIELD) {
        if (providesTypeConditionMatches(activeType, forTypeName, schema)) {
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
