import { Kind, type SelectionSetNode } from 'graphql';
import { EMPTY_ARRAY } from '../../types.js';

/** Key field names from a merge selection set (`{ email }` -> `['email']`). */
export function mergeKeyNamesFromSelection(selectionSet: SelectionSetNode | undefined): string[] {
  if (!selectionSet) {
    return EMPTY_ARRAY as unknown as string[];
  }
  const names: string[] = [];
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FIELD && selection.name.value !== '__typename') {
      names.push(selection.name.value);
    }
  }
  return names.length === 0 ? (EMPTY_ARRAY as unknown as string[]) : names;
}
