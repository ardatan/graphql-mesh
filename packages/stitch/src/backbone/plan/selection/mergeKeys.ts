import { Kind, type SelectionSetNode } from 'graphql';
import { mergeKeyResponseName } from '../../stitchKeyAlias.js';

/** Response names of a merge selection set (`{ key: email }` -> `['key']`). */
export function mergeKeyNamesFromSelection(selectionSet: SelectionSetNode | undefined): string[] {
  if (!selectionSet) {
    return [];
  }
  const names: string[] = [];
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FIELD && selection.name.value !== '__typename') {
      names.push(selection.alias?.value ?? selection.name.value);
    }
  }
  return names;
}

/** Response names of the fields written directly in `selectionSet`. */
export function collectTopLevelMergeKeyResponseNames(selectionSet: SelectionSetNode): Set<string> {
  const names = new Set<string>();
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FIELD) {
      names.add(mergeKeyResponseName(selection));
    }
  }
  return names;
}

/**
 * Response names that merge callbacks can read from the result of `selectionSet`,
 * including fields under fragments that hold extra `@skip` and `@include` conditions.
 */
export function collectMergeKeyResponseNames(selectionSet: SelectionSetNode): Set<string> {
  const names = collectTopLevelMergeKeyResponseNames(selectionSet);
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.INLINE_FRAGMENT && sel.typeCondition == null) {
      for (const name of collectMergeKeyResponseNames(sel.selectionSet)) {
        names.add(name);
      }
    }
  }
  return names;
}
