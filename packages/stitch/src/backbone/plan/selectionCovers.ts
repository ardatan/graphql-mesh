import { Kind, type FieldNode, type SelectionSetNode } from 'graphql';
import { shouldIncludeNode, type VariableValues } from '@graphql-tools/utils';

/**
 * True when `source` covers every field (including nested trees) that `needed`
 * asks for. Inline fragments on `needed` are treated as always-needed (no
 * runtime typename). Fragment spreads are unprovable and fail closed.
 *
 * Source fields under typed inline fragments are not counted toward
 * unconditional coverage: a concrete `... on Person { id }` does not prove
 * `id` is fetched for every runtime parent. `@skip` / `@include` that evaluate
 * to omitted (when `variableValues` is provided) also do not count.
 */
export function selectionSetCovers(
  source: SelectionSetNode | undefined,
  needed: SelectionSetNode | undefined,
  variableValues?: VariableValues,
): boolean {
  if (needed == null || !needed.selections.length) {
    return true;
  }
  if (source == null) {
    return false;
  }
  const have = collectFieldTrees(source, variableValues);
  if (!have) {
    return false;
  }
  for (const sel of needed.selections) {
    if (variableValues != null && !shouldIncludeNode(variableValues, sel)) {
      continue;
    }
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
        if (!selectionSetCovers(srcNested, sel.selectionSet, variableValues)) {
          return false;
        }
      }
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      if (!selectionSetCovers(source, sel.selectionSet, variableValues)) {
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
  variableValues?: VariableValues,
): boolean {
  if (needed?.selectionSet == null || !needed.selectionSet.selections.length) {
    return true;
  }
  return selectionSetCovers(source?.selectionSet, needed.selectionSet, variableValues);
}

function collectFieldTrees(
  ss: SelectionSetNode,
  variableValues?: VariableValues,
): Map<string, SelectionSetNode | null> | null {
  const m = new Map<string, SelectionSetNode | null>();
  for (const sel of ss.selections) {
    if (variableValues != null && !shouldIncludeNode(variableValues, sel)) {
      continue;
    }
    if (sel.kind === Kind.FIELD) {
      addFieldTree(m, sel);
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      // Typed fragments are unproven for unconditional coverage: a concrete
      // hop that only requests `... on Person { id }` does not cover a plain
      // `id` selection when the runtime parent may be another implementation.
      if (sel.typeCondition != null) {
        continue;
      }
      const inner = collectFieldTrees(sel.selectionSet, variableValues);
      if (!inner) {
        return null;
      }
      for (const [k, v] of inner) {
        mergeTreeEntry(m, k, v);
      }
    } else {
      return null;
    }
  }
  return m;
}

function addFieldTree(m: Map<string, SelectionSetNode | null>, sel: FieldNode): void {
  if (sel.name.value === '__typename') {
    return;
  }
  const key = sel.alias?.value ?? sel.name.value;
  mergeTreeEntry(m, key, sel.selectionSet ?? null);
}

function mergeTreeEntry(
  m: Map<string, SelectionSetNode | null>,
  key: string,
  nested: SelectionSetNode | null,
): void {
  const prior = m.get(key);
  if (nested != null && prior != null) {
    m.set(key, unionSelectionSets(prior, nested));
  } else if (nested != null && (prior === undefined || prior === null)) {
    m.set(key, nested);
  } else if (!m.has(key)) {
    m.set(key, nested);
  }
}

function unionSelectionSets(a: SelectionSetNode, b: SelectionSetNode): SelectionSetNode {
  return {
    kind: Kind.SELECTION_SET,
    selections: [...a.selections, ...b.selections],
  };
}
