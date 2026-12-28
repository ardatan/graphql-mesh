import type { QueryPlanNode } from '../../../types.js';
import { nodeCompletesIdList } from '../foldHelpers.js';

export type EntityFetch = Extract<QueryPlanNode, { kind: 'Fetch' | 'BatchFetch' }>;

export function isEntityFetch(node: QueryPlanNode): node is EntityFetch {
  if (node.kind === 'BatchFetch') {
    return node.resolveToBatch == null && node.continue == null;
  }
  return (
    node.kind === 'Fetch' &&
    node.entityTypeName != null &&
    node.rootField == null &&
    node.resolveToWrite == null &&
    node.continue == null
  );
}

/**
 * The nodes that can read from each node, by index. Fetches of one `combineGroup` can share a
 * request, so each of them can wait for what the others wait for and can be read by what reads
 * from the others. Each group is listed once, by its first fetch.
 */
export function dependentsOf(nodes: readonly QueryPlanNode[]) {
  const owner = new Map<string, number>();
  nodes.forEach((node, i) => {
    for (const id of [...nodeCompletesIdList(node), ...(node.id == null ? [] : [node.id])]) {
      owner.set(id, i);
    }
  });
  const groups = new Map<number, number[]>();
  const groupOfNode = nodes.map((node, i) => {
    if ((node.kind !== 'Fetch' && node.kind !== 'BatchFetch') || node.combineGroup == null) {
      return [i];
    }
    const members = groups.get(node.combineGroup) ?? [];
    members.push(i);
    groups.set(node.combineGroup, members);
    return members;
  });
  const dependents: Set<number>[] = nodes.map(() => new Set());
  nodes.forEach((node, i) => {
    for (const id of node.dependsOn ?? []) {
      const producer = owner.get(id);
      if (producer == null || groupOfNode[producer] === groupOfNode[i]) {
        continue;
      }
      for (const member of groupOfNode[producer]!) {
        dependents[member]!.add(groupOfNode[i]![0]!);
      }
    }
  });
  return { dependents, groupOf: (i: number): readonly number[] => groupOfNode[i]! };
}
