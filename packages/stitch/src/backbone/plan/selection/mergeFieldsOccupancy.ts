import {
  Kind,
  type DirectiveNode,
  type FieldNode,
  type InlineFragmentNode,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';

export function isSkipOrIncludeDirective(d: DirectiveNode): boolean {
  return d.name.value === 'skip' || d.name.value === 'include';
}

/**
 * Response keys still occupied after gated leaves are rewritten into inline
 * fragments (`availableNames` drops the plain key so a later sibling can wrap).
 * Walks shallow wrap contents so `__mesh_rss_*` isolation sees them.
 */
export function collectOccupiedResponseKeys(
  available: readonly SelectionNode[],
  availableNames: ReadonlyMap<string, number>,
): Set<string> {
  const occupied = new Set(availableNames.keys());
  for (const sel of available) {
    if (sel.kind === Kind.FIELD) {
      occupied.add(sel.alias?.value ?? sel.name.value);
      continue;
    }
    if (sel.kind !== Kind.INLINE_FRAGMENT) {
      continue;
    }
    for (const nested of sel.selectionSet.selections) {
      if (nested.kind === Kind.FIELD) {
        occupied.add(nested.alias?.value ?? nested.name.value);
      }
    }
  }
  return occupied;
}

/** First field (plain or inside a gated wrap) that claims `responseKey`. */
export function findFieldOccupyingResponseKey(
  available: readonly SelectionNode[],
  responseKey: string,
): FieldNode | undefined {
  for (const sel of available) {
    if (sel.kind === Kind.FIELD) {
      if ((sel.alias?.value ?? sel.name.value) === responseKey) {
        return sel;
      }
      continue;
    }
    if (sel.kind !== Kind.INLINE_FRAGMENT) {
      continue;
    }
    for (const nested of sel.selectionSet.selections) {
      if (
        nested.kind === Kind.FIELD &&
        (nested.alias?.value ?? nested.name.value) === responseKey
      ) {
        return nested;
      }
    }
  }
  return undefined;
}

/**
 * Gated wrap (`... on T @include/@skip { field }`) that already claims
 * `responseKey`. Gates live on the fragment after leaf rewriting.
 */
export function findGatedWrapOccupyingResponseKey(
  available: readonly SelectionNode[],
  responseKey: string,
): { wrap: InlineFragmentNode; field: FieldNode } | undefined {
  for (const sel of available) {
    if (sel.kind !== Kind.INLINE_FRAGMENT) {
      continue;
    }
    const gates = (sel.directives ?? []).filter(isSkipOrIncludeDirective);
    if (!gates.length) {
      continue;
    }
    for (const nested of sel.selectionSet.selections) {
      if (
        nested.kind === Kind.FIELD &&
        (nested.alias?.value ?? nested.name.value) === responseKey
      ) {
        return { wrap: sel, field: nested };
      }
    }
  }
  return undefined;
}

/**
 * Find a typed inline fragment in `set`, including under enclosing abstract
 * arms (`... on Action { ... on OnlyA { … } }` vs a top-level OnlyA stub).
 */
export function findTypedInlineFragment(
  set: SelectionSetNode,
  typeName: string,
): InlineFragmentNode | undefined {
  for (const m of set.selections) {
    if (m.kind === Kind.INLINE_FRAGMENT && m.typeCondition?.name.value === typeName) {
      return m;
    }
  }
  for (const m of set.selections) {
    if (m.kind === Kind.INLINE_FRAGMENT && m.selectionSet) {
      const nested = findTypedInlineFragment(m.selectionSet, typeName);
      if (nested) {
        return nested;
      }
    }
  }
  return undefined;
}
