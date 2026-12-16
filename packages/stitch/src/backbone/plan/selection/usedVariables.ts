import { visit, type SelectionNode, type VariableDefinitionNode } from 'graphql';

/** Variable names referenced by a planned selection. Plan time only. */
export function collectUsedVariableNames(node: SelectionNode): Set<string> {
  const used = new Set<string>();
  visit(node, {
    Variable(variable) {
      used.add(variable.name.value);
    },
  });
  return used;
}

export function filterVariableDefinitions(
  defs: readonly VariableDefinitionNode[] | undefined,
  used: Set<string>,
): VariableDefinitionNode[] | undefined {
  if (!defs?.length) {
    return undefined;
  }
  const filtered = defs.filter(def => used.has(def.variable.name.value));
  return filtered.length ? filtered : undefined;
}
