import {
  Kind,
  type FieldNode,
  type FragmentDefinitionNode,
  type InlineFragmentNode,
  type SelectionNode,
} from 'graphql';
import { selectionSetOf } from './setBasics.js';

const responseKeyOf = (field: FieldNode) => field.alias?.value ?? field.name.value;

/**
 * The part of `selections` that `planned` does not contain, compared by response key.
 *
 * A delegation map can hold a trimmed copy of a client field, for example `item { title }` for
 * `item { title reviews { author { name } } }`. Planning the trimmed copy must not count as
 * planning the rest of that field.
 */
export function unplannedSelections(
  selections: readonly SelectionNode[],
  planned: readonly SelectionNode[],
  fragments: Record<string, FragmentDefinitionNode>,
): SelectionNode[] {
  const plannedFields: FieldNode[] = [];
  const plannedFragments: InlineFragmentNode[] = [];
  for (const sel of planned) {
    if (sel.kind === Kind.FIELD) {
      plannedFields.push(sel);
    } else {
      plannedFragments.push(toInlineFragment(sel, fragments));
    }
  }
  const rest: SelectionNode[] = [];
  for (const sel of selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value === '__typename') {
        continue;
      }
      const same = plannedFields.filter(p => responseKeyOf(p) === responseKeyOf(sel));
      if (!same.length) {
        rest.push(sel);
      } else if (sel.selectionSet) {
        const nested = unplannedSelections(
          sel.selectionSet.selections,
          same.flatMap(p => p.selectionSet?.selections ?? []),
          fragments,
        );
        if (nested.length) {
          rest.push({ ...sel, selectionSet: selectionSetOf(nested) });
        }
      }
      continue;
    }
    const fragment = toInlineFragment(sel, fragments);
    const typeCondition = fragment.typeCondition?.name.value;
    // Fields planned without a type condition also cover every fragment.
    const nested = unplannedSelections(
      fragment.selectionSet.selections,
      [
        ...plannedFields,
        ...plannedFragments
          .filter(p => p.typeCondition?.name.value === typeCondition)
          .flatMap(p => p.selectionSet.selections),
      ],
      fragments,
    );
    if (nested.length) {
      rest.push({ ...fragment, selectionSet: selectionSetOf(nested) });
    }
  }
  return rest;
}

function toInlineFragment(
  sel: Exclude<SelectionNode, FieldNode>,
  fragments: Record<string, FragmentDefinitionNode>,
): InlineFragmentNode {
  if (sel.kind === Kind.INLINE_FRAGMENT) {
    return sel;
  }
  const fragment = fragments[sel.name.value];
  return {
    kind: Kind.INLINE_FRAGMENT,
    typeCondition: fragment?.typeCondition,
    directives: sel.directives,
    selectionSet: fragment?.selectionSet ?? selectionSetOf([]),
  };
}
