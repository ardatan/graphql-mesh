import { Kind, type DirectiveNode, type FieldNode, type SelectionSetNode } from 'graphql';
import { findTypedInlineFragment, isSkipOrIncludeDirective } from './mergeFieldsOccupancy.js';

/**
 * Collect `@skip`/`@include` only. Spread→inline rewrites must not copy
 * FRAGMENT_SPREAD-only directives onto INLINE_FRAGMENT (subgraph validation).
 */
export function skipIncludeDirectives(
  ...groups: Array<readonly DirectiveNode[] | undefined>
): DirectiveNode[] | undefined {
  const out: DirectiveNode[] = [];
  for (const group of groups) {
    for (const d of group ?? []) {
      if (isSkipOrIncludeDirective(d)) {
        out.push(d);
      }
    }
  }
  return out.length ? out : undefined;
}

/**
 * True when `extra` selects non-__typename fields under a typed inline fragment
 * that `base` only carries as a typename stub (exclusive shareable prune).
 * Merging those would undo intersection-null and leak exclusive values.
 * Compares across enclosing fragment scopes so
 * `{ ... on Action { ... on OnlyA { tag } } }` still matches a client
 * `... on OnlyA { __typename }` stub.
 */
export function expandsTypenameOnlyArms(base: FieldNode, extra: FieldNode): boolean {
  if (!base.selectionSet || !extra.selectionSet) {
    return false;
  }
  const expandsSet = (baseSet: SelectionSetNode, extraSet: SelectionSetNode): boolean => {
    for (const sel of extraSet.selections) {
      if (sel.kind === Kind.INLINE_FRAGMENT && sel.typeCondition) {
        const cond = sel.typeCondition.name.value;
        const baseFrag = findTypedInlineFragment(baseSet, cond);
        if (baseFrag?.selectionSet) {
          const baseOnlyTypename = baseFrag.selectionSet.selections.every(
            s => s.kind === Kind.FIELD && s.name.value === '__typename' && !s.alias,
          );
          const extraHasMore = sel.selectionSet.selections.some(
            s => !(s.kind === Kind.FIELD && s.name.value === '__typename' && !s.alias),
          );
          if (baseOnlyTypename && extraHasMore) {
            return true;
          }
          if (expandsSet(baseFrag.selectionSet, sel.selectionSet)) {
            return true;
          }
        } else if (expandsSet(baseSet, sel.selectionSet)) {
          // Enclosing abstract arm in `extra` with no peer in `base` — compare
          // its nested concrete selections against this baseSet.
          return true;
        }
        continue;
      }
      if (sel.kind === Kind.FIELD && sel.selectionSet) {
        const responseKey = sel.alias?.value ?? sel.name.value;
        const baseField = baseSet.selections.find(
          (m): m is FieldNode =>
            m.kind === Kind.FIELD && (m.alias?.value ?? m.name.value) === responseKey,
        );
        if (baseField?.selectionSet && expandsSet(baseField.selectionSet, sel.selectionSet)) {
          return true;
        }
      }
    }
    return false;
  };
  return expandsSet(base.selectionSet, extra.selectionSet);
}
