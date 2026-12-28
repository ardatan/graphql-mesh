import { Kind, type SelectionSetNode } from 'graphql';
import type { PlanDraftNode } from '../../types.js';
import { planFieldNodesByField, type PlanCtx } from '../resolveTo/deps.js';
import { responseNameOf } from './conflicts.js';

function fieldNamesIn(selectionSet: SelectionSetNode, into: Set<string> = new Set()) {
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      into.add(sel.name.value);
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      fieldNamesIn(sel.selectionSet, into);
    }
  }
  return into;
}

/** Isolated aliases of the requirements of the fields that one entity fetch selects. */
function remapsFor(
  planCtx: PlanCtx,
  typeName: string,
  selectionSet: SelectionSetNode,
): Record<string, string> | undefined {
  const remaps: Record<string, string> = Object.create(null);
  const ambiguous = new Set<string>();
  for (const fieldName of fieldNamesIn(selectionSet)) {
    const own = planCtx.resolveToRssRemaps.get(`${typeName}.${fieldName}`);
    if (!own) {
      continue;
    }
    for (const [name, alias] of Object.entries(own)) {
      if (remaps[name] != null && remaps[name] !== alias) {
        ambiguous.add(name);
      }
      remaps[name] = alias;
    }
  }
  if (!Object.keys(remaps).length) {
    return undefined;
  }
  const depsByField = planFieldNodesByField(planCtx)?.[typeName];
  for (const fieldName of fieldNamesIn(selectionSet)) {
    for (const dep of depsByField?.[fieldName] ?? []) {
      const name = responseNameOf(dep);
      if (remaps[name] != null) {
        ambiguous.add(name);
      }
    }
  }
  for (const name of ambiguous) {
    delete remaps[name];
  }
  return Object.keys(remaps).length ? remaps : undefined;
}

/**
 * Let the merge callbacks of an entity fetch read requirements that were fetched under an
 * isolated alias by the names they expect. Reuse compares unmapped keys, so such fetches skip it.
 */
export function stampDependencyRemaps(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  if (!planCtx.resolveToRssRemaps.size) {
    return root;
  }
  const stamp = (node: PlanDraftNode): PlanDraftNode => {
    switch (node.kind) {
      case 'Sequence':
      case 'Parallel':
        return { kind: node.kind, nodes: node.nodes.map(stamp) };
      case 'Condition':
        return {
          ...node,
          ifClause: node.ifClause ? stamp(node.ifClause) : undefined,
          elseClause: node.elseClause ? stamp(node.elseClause) : undefined,
        };
      case 'Fetch': {
        const next = node.continue ? { ...node, continue: stamp(node.continue) } : node;
        const dependencyRemaps =
          node.entityTypeName && !node.resolveToWrite
            ? remapsFor(planCtx, node.entityTypeName, node.selectionSet)
            : undefined;
        return dependencyRemaps
          ? {
              ...next,
              dependencyRemaps,
              reuseSelection: undefined,
              prefetchDependsOn: undefined,
              prefetchFlattenPaths: undefined,
            }
          : next;
      }
      case 'BatchFetch':
        return {
          ...node,
          aliases: node.aliases.map(alias => {
            const dependencyRemaps = remapsFor(planCtx, alias.entityTypeName, alias.selectionSet);
            return dependencyRemaps
              ? { ...alias, dependencyRemaps, reuseSelection: undefined }
              : alias;
          }),
          continue: node.continue ? stamp(node.continue) : undefined,
        };
      case 'Island':
      case 'Subscription':
        return node.continue ? { ...node, continue: stamp(node.continue) } : node;
      default:
        return node;
    }
  };
  return stamp(root);
}
