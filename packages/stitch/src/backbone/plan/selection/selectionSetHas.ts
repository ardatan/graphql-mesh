import {
  Kind,
  type DirectiveNode,
  type FragmentDefinitionNode,
  type GraphQLSchema,
  type SelectionSetNode,
} from 'graphql';
import { fragmentConditionCoversType } from './responseKeys.js';

export function isGate({ name }: DirectiveNode): boolean {
  return name.value === 'include' || name.value === 'skip';
}

/**
 * True when an *unaliased* `fieldName` appears for `typeName` (bare field, or
 * under inline fragments / spreads whose type condition covers `typeName`).
 * A key only under `... on Toy` must not suppress parent-level injection for
 * interface `Product` (Book would otherwise lack identity for its follow-up).
 * Aliased identity (`keyAlias: upc`) does not satisfy merge-key needs, and
 * neither does a selection with `@include` or `@skip`, which can be left out.
 */
export function selectionSetHasUnaliasedField(
  selectionSet: SelectionSetNode,
  fieldName: string,
  typeName: string,
  schema: GraphQLSchema,
  fragments?: Record<string, FragmentDefinitionNode>,
  seenSpreads?: Set<string>,
): boolean {
  const seen = seenSpreads ?? new Set<string>();
  for (const sel of selectionSet.selections) {
    if (sel.directives?.length && sel.directives.some(isGate)) {
      continue;
    }
    if (sel.kind === Kind.FIELD && sel.alias == null && sel.name.value === fieldName) {
      return true;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      const cond = sel.typeCondition?.name.value;
      if (cond && !fragmentConditionCoversType(cond, typeName, schema)) {
        continue;
      }
      if (
        selectionSetHasUnaliasedField(
          sel.selectionSet,
          fieldName,
          typeName,
          schema,
          fragments,
          seen,
        )
      ) {
        return true;
      }
      continue;
    }
    if (sel.kind === Kind.FRAGMENT_SPREAD && fragments) {
      const name = sel.name.value;
      if (seen.has(name)) {
        continue;
      }
      const frag = fragments[name];
      if (!frag) {
        continue;
      }
      const cond = frag.typeCondition.name.value;
      if (!fragmentConditionCoversType(cond, typeName, schema)) {
        continue;
      }
      seen.add(name);
      if (
        selectionSetHasUnaliasedField(
          frag.selectionSet,
          fieldName,
          typeName,
          schema,
          fragments,
          seen,
        )
      ) {
        return true;
      }
    }
  }
  return false;
}
