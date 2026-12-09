import { Kind, type SelectionNode } from 'graphql';

/**
 * Restrict `available` to unconditional fields plus arms for `concreteName`.
 * Sibling concretes (Book vs Magazine) must not contribute coverage when
 * stripping a remnant for the other arm.
 */
export function availableSelectionsForConcrete(
  available: readonly SelectionNode[],
  concreteName: string | undefined,
): SelectionNode[] {
  if (concreteName == null) {
    return [...available];
  }
  const out: SelectionNode[] = [];
  for (const a of available) {
    if (a.kind === Kind.FIELD) {
      out.push(a);
      continue;
    }
    if (a.kind !== Kind.INLINE_FRAGMENT) {
      continue;
    }
    const on = a.typeCondition?.name.value;
    if (on == null) {
      out.push(a);
    } else if (on === concreteName) {
      out.push(...a.selectionSet.selections);
    }
  }
  return out;
}

/** Collect nested selections under `fieldName` across available siblings. */
export function selectionsUnderFieldName(
  available: readonly SelectionNode[],
  fieldName: string,
): SelectionNode[] {
  const out: SelectionNode[] = [];
  for (const a of available) {
    if (a.kind === Kind.FIELD && a.name.value === fieldName && a.selectionSet) {
      out.push(...a.selectionSet.selections);
    } else if (a.kind === Kind.INLINE_FRAGMENT) {
      for (const f of a.selectionSet.selections) {
        if (f.kind === Kind.FIELD && f.name.value === fieldName && f.selectionSet) {
          out.push(...f.selectionSet.selections);
        }
      }
    }
  }
  return out;
}
