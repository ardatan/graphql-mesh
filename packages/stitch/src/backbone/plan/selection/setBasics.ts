import { Kind, type FieldNode, type SelectionNode, type SelectionSetNode } from 'graphql';
import { fieldToSelectionNestingSkipInclude } from './runIfGates.js';

export const TYPENAME_FIELD = Object.freeze<FieldNode>({
  kind: Kind.FIELD,
  name: { kind: Kind.NAME, value: '__typename' },
});

export function selectionSetOf(selections: readonly SelectionNode[]): SelectionSetNode {
  // Nest repeated @skip/@include into inline-fragment scopes so stamped
  // same-name gates stay valid GraphQL (non-repeatable on one location).
  return {
    kind: Kind.SELECTION_SET,
    selections: selections.map(sel =>
      sel.kind === Kind.FIELD ? fieldToSelectionNestingSkipInclude(sel) : sel,
    ),
  };
}

export function ensureTypename(selectionSet: SelectionSetNode): SelectionSetNode {
  const hasTypename = selectionSet.selections.some(
    sel => sel.kind === Kind.FIELD && sel.name.value === '__typename',
  );
  if (hasTypename) {
    return selectionSet;
  }
  return selectionSetOf([TYPENAME_FIELD, ...selectionSet.selections]);
}
