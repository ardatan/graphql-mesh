import { Kind, print, type FieldNode, type SelectionSetNode } from 'graphql';
import { shouldIncludeNode, type VariableValues } from '@graphql-tools/utils';

type FieldTreeEntry = {
  /** Printed argument list (empty string when the field has no arguments). */
  argsSig: string;
  nested: SelectionSetNode | null;
};

/**
 * True when `source` covers every field (including nested trees) that `needed`
 * asks for. Inline fragments on `needed` are treated as always-needed (no
 * runtime typename). Fragment spreads are unprovable and fail closed.
 *
 * Source fields under typed inline fragments are not counted toward
 * unconditional coverage: a concrete `... on Person { id }` does not prove
 * `id` is fetched for every runtime parent. `@skip` / `@include` that evaluate
 * to omitted (when `variableValues` is provided) also do not count.
 *
 * Field arguments are compared exactly (printed AST). `friends(first: 1)` does
 * not cover `friends(first: 10)`.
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
      const entries = have.get(key);
      if (!entries?.length) {
        return false;
      }
      const neededArgs = fieldArgsSignature(sel);
      const match = entries.find(entry => entry.argsSig === neededArgs);
      if (!match) {
        return false;
      }
      if (sel.selectionSet) {
        if (!match.nested) {
          return false;
        }
        if (!selectionSetCovers(match.nested, sel.selectionSet, variableValues)) {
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

/**
 * True when `source` covers every nested selection `needed` requests.
 * Root-field arguments are ignored here: delegated `rootField` nodes often
 * carry placeholder args while the client AST has real ones. Argument
 * equivalence is enforced for nested fields inside {@link selectionSetCovers}.
 */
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

function fieldArgsSignature(field: FieldNode): string {
  if (!field.arguments?.length) {
    return '';
  }
  return print({
    kind: Kind.FIELD,
    name: field.name,
    arguments: field.arguments,
  } as FieldNode);
}

function collectFieldTrees(
  ss: SelectionSetNode,
  variableValues?: VariableValues,
): Map<string, FieldTreeEntry[]> | null {
  const m = new Map<string, FieldTreeEntry[]>();
  for (const sel of ss.selections) {
    if (variableValues != null && !shouldIncludeNode(variableValues, sel)) {
      continue;
    }
    if (sel.kind === Kind.FIELD) {
      addFieldTree(m, sel);
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      // Typed fragments are unproven for unconditional coverage.
      if (sel.typeCondition != null) {
        continue;
      }
      const inner = collectFieldTrees(sel.selectionSet, variableValues);
      if (!inner) {
        return null;
      }
      for (const [k, entries] of inner) {
        for (const entry of entries) {
          mergeTreeEntry(m, k, entry);
        }
      }
    } else {
      return null;
    }
  }
  return m;
}

function addFieldTree(m: Map<string, FieldTreeEntry[]>, sel: FieldNode): void {
  if (sel.name.value === '__typename') {
    return;
  }
  const key = sel.alias?.value ?? sel.name.value;
  mergeTreeEntry(m, key, {
    argsSig: fieldArgsSignature(sel),
    nested: sel.selectionSet ?? null,
  });
}

function mergeTreeEntry(
  m: Map<string, FieldTreeEntry[]>,
  key: string,
  entry: FieldTreeEntry,
): void {
  const list = m.get(key);
  if (!list) {
    m.set(key, [entry]);
    return;
  }
  const prior = list.find(e => e.argsSig === entry.argsSig);
  if (!prior) {
    list.push(entry);
    return;
  }
  if (entry.nested != null && prior.nested != null) {
    prior.nested = unionSelectionSets(prior.nested, entry.nested);
  } else if (entry.nested != null) {
    prior.nested = entry.nested;
  }
}

function unionSelectionSets(a: SelectionSetNode, b: SelectionSetNode): SelectionSetNode {
  return {
    kind: Kind.SELECTION_SET,
    selections: [...a.selections, ...b.selections],
  };
}
