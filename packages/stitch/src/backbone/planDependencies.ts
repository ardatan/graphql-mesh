import { ensureVariableValue } from './runIf.js';
import type { QueryPlanBuildNode, QueryPlanDependencies } from './types.js';

export type ScheduledNode =
  | Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>
  | Extract<QueryPlanBuildNode, { kind: 'BatchFetchNode' }>
  | Extract<QueryPlanBuildNode, { kind: 'IslandNode' }>;

function nodeCompletesIds(node: ScheduledNode): string[] {
  if (node.completesIds?.length) {
    return node.completesIds;
  }
  return node.id ? [node.id] : [];
}

function nodeDependsOn(node: ScheduledNode): string[] {
  return node.dependsOn ?? [];
}

/**
 * Collect executable nodes for one run. Prefer `runIf` (all nodes stay in the
 * set; off nodes no-op at execute). Legacy Condition keeps a single branch from
 * `variableValues`. Island is a node; its continue is queued after.
 */
export function collectExecutableNodes(
  node: QueryPlanBuildNode,
  out: ScheduledNode[],
  variableValues: Record<string, any>,
  variableDefaults?: Record<string, any>,
): void {
  if (node.kind === 'SubscriptionNode') {
    // Subscribe node itself is not a dataflow ScheduledNode — continue runs per event.
    if (node.continue) {
      collectExecutableNodes(node.continue, out, variableValues, variableDefaults);
    }
    return;
  }
  if (node.kind === 'FetchNode' || node.kind === 'BatchFetchNode' || node.kind === 'IslandNode') {
    out.push(node);
    if (
      (node.kind === 'IslandNode' || node.kind === 'FetchNode' || node.kind === 'BatchFetchNode') &&
      node.continue
    ) {
      collectExecutableNodes(node.continue, out, variableValues, variableDefaults);
    }
    return;
  }
  if (node.kind === 'ConditionNode') {
    const value = ensureVariableValue(variableValues, node.condition, variableDefaults);
    const taken = value === true ? node.ifClause : node.elseClause;
    if (taken) {
      collectExecutableNodes(taken, out, variableValues, variableDefaults);
    }
    return;
  }
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    for (const child of node.nodes) {
      collectExecutableNodes(child, out, variableValues, variableDefaults);
    }
  }
}

export function planHasCondition(node: QueryPlanBuildNode): boolean {
  if (node.kind === 'ConditionNode') {
    return true;
  }
  if (
    (node.kind === 'IslandNode' ||
      node.kind === 'FetchNode' ||
      node.kind === 'BatchFetchNode' ||
      node.kind === 'SubscriptionNode') &&
    node.continue
  ) {
    return planHasCondition(node.continue);
  }
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    return node.nodes.some(planHasCondition);
  }
  return false;
}

/**
 * In-degree dependencies for a node list (same order as {@link collectExecutableNodes}).
 * Refuses cycles and dependsOn ids that no node completes.
 */
export function buildQueryPlanDependencies(nodes: ScheduledNode[]): QueryPlanDependencies {
  const n = nodes.length;
  const idOwner = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    for (const id of nodeCompletesIds(nodes[i]!)) {
      if (idOwner.has(id)) {
        throw new Error(`Stitch plan duplicate completes id: ${id}`);
      }
      idOwner.set(id, i);
    }
  }

  const waits = new Array<number>(n).fill(0);
  const dependents: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) {
    const preds = new Set<number>();
    for (const dep of nodeDependsOn(nodes[i]!)) {
      const j = idOwner.get(dep);
      if (j == null) {
        throw new Error(
          `Stitch plan node ${nodeCompletesIds(nodes[i]!).join(',')} depends on unknown id ${dep}`,
        );
      }
      if (j === i) {
        throw new Error(`Stitch plan node depends on itself (${dep}); dependencies would cycle`);
      }
      preds.add(j);
    }
    waits[i] = preds.size;
    for (const j of preds) {
      dependents[j]!.push(i);
    }
  }

  // Kahn check: every node reachable from zero-wait seeds.
  const remaining = waits.slice();
  const queue: number[] = [];
  for (let i = 0; i < n; i++) {
    if (remaining[i] === 0) {
      queue.push(i);
    }
  }
  let seen = 0;
  while (queue.length) {
    const i = queue.pop()!;
    seen++;
    for (const d of dependents[i]!) {
      remaining[d]!--;
      if (remaining[d] === 0) {
        queue.push(d);
      }
    }
  }
  if (seen !== n) {
    throw new Error('Stitch plan dependencies has a cycle');
  }

  return { waits, dependents };
}

/** Copy initial waits for a single execution (mutated as nodes complete). */
export function freshWaits(dependencies: QueryPlanDependencies): number[] {
  return dependencies.waits.slice();
}
