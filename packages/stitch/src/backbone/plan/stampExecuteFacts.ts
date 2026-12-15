import { Kind, type SelectionSetNode } from 'graphql';
import { EMPTY_ARRAY, type PlanDraftNode } from '../types.js';
import type { PlanCtx } from './resolveTo/deps.js';
import { mergeKeyNamesFromSelection } from './selection/mergeKeys.js';
import { collectUsedVariableNames } from './selection/usedVariables.js';

/** Leaf-only: scalar/enum fields, optional inline fragments, no field args. */
function isLeafOnlySelection(selectionSet: SelectionSetNode): boolean {
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      if (!sel.selectionSet || !isLeafOnlySelection(sel.selectionSet)) {
        return false;
      }
      continue;
    }
    if (sel.kind !== Kind.FIELD) {
      return false;
    }
    if (sel.name.value === '__typename') {
      continue;
    }
    if (sel.selectionSet || sel.arguments?.length) {
      return false;
    }
  }
  return true;
}

function usedNames(node: Parameters<typeof collectUsedVariableNames>[0]): readonly string[] {
  const names = collectUsedVariableNames(node);
  return names.size === 0 ? EMPTY_ARRAY : [...names];
}

function selectedNames(selectionSet: SelectionSetNode): string[] {
  const names: string[] = [];
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD && sel.name.value !== '__typename') {
      names.push(sel.name.value);
    }
  }
  return names;
}

function rootTopKeys(selectionSet: SelectionSetNode | undefined): string[] {
  const names: string[] = [];
  for (const sel of selectionSet?.selections ?? []) {
    if (sel.kind === Kind.FIELD && sel.name.value !== '__typename') {
      names.push(sel.alias?.value ?? sel.name.value);
    }
  }
  return names;
}

function mergeKeysFor(
  planCtx: PlanCtx,
  subschema: Extract<PlanDraftNode, { kind: 'Fetch' }>['subschema'],
  entityTypeName: string | undefined,
): { mergeKeyNames: string[]; allMergeKeyNames: string[] } {
  if (entityTypeName == null) {
    return {
      mergeKeyNames: EMPTY_ARRAY as unknown as string[],
      allMergeKeyNames: EMPTY_ARRAY as unknown as string[],
    };
  }
  const merged = planCtx.stitchingInfo.mergedTypes[entityTypeName];
  const mergeKeyNames = mergeKeyNamesFromSelection(merged?.selectionSets.get(subschema));
  const all = new Set<string>();
  if (merged != null) {
    for (const selectionSet of merged.selectionSets.values()) {
      for (const name of mergeKeyNamesFromSelection(selectionSet)) {
        all.add(name);
      }
    }
  }
  return {
    mergeKeyNames: mergeKeyNames.length === 0 ? (EMPTY_ARRAY as unknown as string[]) : mergeKeyNames,
    allMergeKeyNames: all.size === 0 ? (EMPTY_ARRAY as unknown as string[]) : [...all],
  };
}

/**
 * Stamp facts execute used to recompute from node AST: used variable names,
 * leaf-only selections, and merge-key field names. Runs after coalesce.
 */
export function stampExecuteFacts(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  if (root.kind === 'Sequence' || root.kind === 'Parallel') {
    return { kind: root.kind, nodes: root.nodes.map(node => stampExecuteFacts(node, planCtx)) };
  }
  if (root.kind === 'Condition') {
    return {
      ...root,
      ifClause: root.ifClause ? stampExecuteFacts(root.ifClause, planCtx) : undefined,
      elseClause: root.elseClause ? stampExecuteFacts(root.elseClause, planCtx) : undefined,
    };
  }
  if (root.kind === 'Island') {
    return {
      ...root,
      usedVariableNames: usedNames(root.fieldNode),
      continue: root.continue ? stampExecuteFacts(root.continue, planCtx) : undefined,
    };
  }
  if (root.kind === 'Subscription') {
    return root.continue ? { ...root, continue: stampExecuteFacts(root.continue, planCtx) } : root;
  }
  if (root.kind === 'Fetch') {
    const clientFieldNode = root.resolveToWrite?.clientFieldNode;
    const resolveToWrite =
      root.resolveToWrite == null
        ? undefined
        : {
            ...root.resolveToWrite,
            usedVariableNames: clientFieldNode ? usedNames(clientFieldNode) : undefined,
          };
    const keys = mergeKeysFor(planCtx, root.subschema, root.entityTypeName);
    return {
      ...root,
      leafOnly: root.entityTypeName ? isLeafOnlySelection(root.selectionSet) : root.leafOnly,
      selectedFieldNames: selectedNames(root.selectionSet),
      rootTopResponseKeys: rootTopKeys(root.rootField?.selectionSet),
      usedVariableNames: clientFieldNode ? usedNames(clientFieldNode) : root.usedVariableNames,
      mergeKeyNames: keys.mergeKeyNames,
      allMergeKeyNames: keys.allMergeKeyNames,
      resolveToWrite,
      continue: root.continue ? stampExecuteFacts(root.continue, planCtx) : undefined,
    };
  }
  if (root.kind === 'BatchFetch') {
    const clientFieldNode = root.resolveToBatch?.clientFieldNode;
    return {
      ...root,
      aliases: root.aliases.map(alias => {
        const keys = mergeKeysFor(planCtx, root.subschema, alias.entityTypeName);
        return {
          ...alias,
          leafOnly: isLeafOnlySelection(alias.selectionSet),
          mergeKeyNames: keys.mergeKeyNames,
          allMergeKeyNames: keys.allMergeKeyNames,
        };
      }),
      resolveToBatch:
        root.resolveToBatch == null
          ? undefined
          : {
              ...root.resolveToBatch,
              usedVariableNames: clientFieldNode
                ? usedNames(clientFieldNode)
                : root.resolveToBatch.usedVariableNames,
            },
      continue: root.continue ? stampExecuteFacts(root.continue, planCtx) : undefined,
    };
  }
  return root;
}
