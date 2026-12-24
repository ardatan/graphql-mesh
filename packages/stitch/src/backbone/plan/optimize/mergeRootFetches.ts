import type { FieldNode } from 'graphql';
import { collectExecutableNodes } from '../../planDependencies.js';
import type { PlanDraftNode, QueryPlanNode, StitchRunIf } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { makeSubschemaKeyFn } from './foldHelpers.js';

type RootFetch = Extract<PlanDraftNode, { kind: 'Fetch' }>;

function runIfKey(runIf: StitchRunIf | undefined): string {
  return runIf == null ? '' : JSON.stringify(runIf);
}

function depsKey(dependsOn: readonly string[] | undefined): string {
  if (!dependsOn?.length) {
    return '';
  }
  return dependsOn.length === 1 ? dependsOn[0]! : [...dependsOn].sort().join('\0');
}

function canMergeRoot(node: PlanDraftNode): node is RootFetch {
  return (
    node.kind === 'Fetch' &&
    node.rootField != null &&
    node.entityTypeName == null &&
    node.resolveToWrite == null &&
    node.continue == null &&
    node.contextArguments == null &&
    (node.subschema.transforms == null || node.subschema.transforms.length === 0)
  );
}

/**
 * Query root fields that hit the same subgraph with the same ready-set can
 * share one HTTP call. Mutations stay one field per fetch so document order
 * and abort-after-null still hold.
 */
export function mergeSameSubgraphRootFetches(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  if (planCtx.operation.operation !== 'query') {
    return root;
  }
  const nodes: QueryPlanNode[] = [];
  collectExecutableNodes(root, nodes, {});
  const subKey = makeSubschemaKeyFn();
  const groups = new Map<string, RootFetch[]>();
  for (const node of nodes) {
    if (!canMergeRoot(node)) {
      continue;
    }
    const key = `${subKey(node.subschema)}::${depsKey(node.dependsOn)}::${runIfKey(node.runIf)}`;
    const list = groups.get(key);
    if (list) {
      list.push(node);
    } else {
      groups.set(key, [node]);
    }
  }

  const replacement = new Map<RootFetch, RootFetch>();
  const removed = new Set<RootFetch>();
  for (const group of groups.values()) {
    if (group.length < 2) {
      continue;
    }
    const first = group[0]!;
    const rootFields: FieldNode[] = group.map(node => node.rootField!);
    const completesIds = group.flatMap(node =>
      node.completesIds?.length ? node.completesIds : node.id ? [node.id] : [],
    );
    const merged: RootFetch = {
      ...first,
      rootFields,
      completesIds: completesIds.length ? completesIds : first.completesIds,
      selectionSet: {
        kind: first.selectionSet.kind,
        selections: rootFields.flatMap(field => field.selectionSet?.selections ?? []),
      },
    };
    replacement.set(first, merged);
    for (let i = 1; i < group.length; i++) {
      removed.add(group[i]!);
    }
  }
  if (!replacement.size) {
    return root;
  }

  const rewrite = (node: PlanDraftNode): PlanDraftNode | null => {
    if (node.kind === 'Fetch' && removed.has(node)) {
      return null;
    }
    if (node.kind === 'Fetch' && replacement.has(node)) {
      return replacement.get(node)!;
    }
    if (node.kind === 'Sequence' || node.kind === 'Parallel') {
      const next = node.nodes.map(rewrite).filter((child): child is PlanDraftNode => child != null);
      if (!next.length) {
        return null;
      }
      return next.length === 1 ? next[0]! : { ...node, nodes: next };
    }
    if (
      (node.kind === 'Fetch' || node.kind === 'BatchFetch' || node.kind === 'Island') &&
      node.continue
    ) {
      const continued = rewrite(node.continue);
      return continued == null
        ? { ...node, continue: undefined }
        : { ...node, continue: continued };
    }
    return node;
  };
  return rewrite(root) ?? root;
}
