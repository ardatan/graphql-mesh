import { Kind, type FieldNode, type SelectionSetNode } from 'graphql';

/**
 * True when `source` covers every field (including nested trees) that `needed`
 * asks for. Inline fragments on `needed` are treated as always-needed (no
 * runtime typename). Fragment spreads are unprovable and fail closed.
 */
export function selectionSetCovers(
  source: SelectionSetNode | undefined,
  needed: SelectionSetNode | undefined,
): boolean {
  if (needed == null || !needed.selections.length) {
    return true;
  }
  if (source == null) {
    return false;
  }
  const have = collectFieldTrees(source);
  if (!have) {
    return false;
  }
  for (const sel of needed.selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value === '__typename') {
        continue;
      }
      const key = sel.alias?.value ?? sel.name.value;
      if (!have.has(key)) {
        return false;
      }
      if (sel.selectionSet) {
        const srcNested = have.get(key);
        if (!srcNested) {
          return false;
        }
        if (!selectionSetCovers(srcNested, sel.selectionSet)) {
          return false;
        }
      }
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      if (!selectionSetCovers(source, sel.selectionSet)) {
        return false;
      }
    } else {
      return false;
    }
  }
  return true;
}

/** True when `source` covers every nested selection `needed` requests. */
export function fieldSelectionCovers(
  source: FieldNode | undefined,
  needed: FieldNode | undefined,
): boolean {
  if (needed?.selectionSet == null || !needed.selectionSet.selections.length) {
    return true;
  }
  return selectionSetCovers(source?.selectionSet, needed.selectionSet);
}

function collectFieldTrees(ss: SelectionSetNode): Map<string, SelectionSetNode | null> | null {
  const m = new Map<string, SelectionSetNode | null>();
  for (const sel of ss.selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value === '__typename') {
        continue;
      }
      const key = sel.alias?.value ?? sel.name.value;
      const nested = sel.selectionSet ?? null;
      const prior = m.get(key);
      if (nested != null && prior != null) {
        m.set(key, unionSelectionSets(prior, nested));
      } else if (nested != null && (prior === undefined || prior === null)) {
        m.set(key, nested);
      } else if (!m.has(key)) {
        m.set(key, nested);
      }
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      const inner = collectFieldTrees(sel.selectionSet);
      if (!inner) {
        return null;
      }
      for (const [k, v] of inner) {
        const prior = m.get(k);
        if (v != null && prior != null) {
          m.set(k, unionSelectionSets(prior, v));
        } else if (v != null && (prior === undefined || prior === null)) {
          m.set(k, v);
        } else if (!m.has(k)) {
          m.set(k, v);
        }
      }
    } else {
      return null;
    }
  }
  return m;
}

function unionSelectionSets(a: SelectionSetNode, b: SelectionSetNode): SelectionSetNode {
  return {
    kind: Kind.SELECTION_SET,
    selections: [...a.selections, ...b.selections],
  };
}
