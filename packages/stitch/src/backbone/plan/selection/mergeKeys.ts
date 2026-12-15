import { Kind, type SelectionSetNode } from 'graphql';

/** Key field names from a merge selection set (`{ email }` -> `['email']`). */
export function mergeKeyNamesFromSelection(
  selectionSet: SelectionSetNode | undefined,
): string[] {
  if (!selectionSet) {
    return [];
  }
  const names: string[] = [];
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FIELD && selection.name.value !== '__typename') {
      names.push(selection.name.value);
    }
  }
  return names;
}
