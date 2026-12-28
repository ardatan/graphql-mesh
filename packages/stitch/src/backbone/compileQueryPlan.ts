import { buildCombinedRequests } from './plan/optimize/combineRequests.js';
import type { PlanCtx } from './plan/resolveTo/deps.js';
import {
  buildQueryPlanDependencies,
  collectExecutableNodes,
  planHasCondition,
  type ScheduledNode,
} from './planDependencies.js';
import type {
  PathSegment,
  PlanDraftNode,
  QueryPlanDependencies,
  QueryPlanExecution,
  QueryPlanNode,
  QueryPlanNodes,
} from './types.js';

const EMPTY_DEPENDENCIES: QueryPlanDependencies = { waits: [], dependents: [] };

/**
 * Compile a node tree into a flat execution. Every tree gets a execution, including
 * an empty node list. Condition trees compile both branches in
 * {@link compileQueryPlanExecution}; this function collects nodes with the given
 * variable values so a taken branch can be compiled on its own.
 * Sync topo mode runs nodes in a precomputed order when Island, resolveTo,
 * fromContext, and concurrent same-key root merges are absent. Other node sets
 * keep the same nodes and dependencies with mode dataflow.
 */
export function compileQueryPlanNodes(
  root: PlanDraftNode,
  dependencies?: QueryPlanDependencies,
  variableValues: Record<string, unknown> = {},
  planCtx?: PlanCtx,
): QueryPlanNodes {
  const nodes: ScheduledNode[] = [];
  collectExecutableNodes(root, nodes, variableValues);
  const execution = queryPlanFromNodes(nodes, dependencies);
  const combinedRequests = planCtx && buildCombinedRequests(nodes, planCtx);
  return combinedRequests ? { ...execution, combinedRequests } : execution;
}

function queryPlanFromNodes(
  nodes: ScheduledNode[],
  dependencies?: QueryPlanDependencies,
): QueryPlanNodes {
  const concreteNodes = nodes.filter(isConcreteResolveToNode);
  if (!nodes.length) {
    return {
      nodes,
      dependencies: EMPTY_DEPENDENCIES,
      topoOrder: [],
      mode: 'syncTopo',
      concreteNodes,
    };
  }

  const resolvedDependencies =
    dependencies && dependencies.waits.length === nodes.length
      ? dependencies
      : buildQueryPlanDependencies(nodes);
  const topoOrder = topologicalOrder(resolvedDependencies) ?? nodes.map((_, index) => index);

  let syncTopo = true;
  for (const node of nodes) {
    if (node.kind === 'Island') {
      syncTopo = false;
      break;
    }
    if (node.kind === 'Fetch') {
      if (node.resolveToWrite || node.contextArguments?.length) {
        syncTopo = false;
        break;
      }
    } else if (node.kind === 'BatchFetch') {
      if (node.resolveToBatch) {
        syncTopo = false;
        break;
      }
      for (const alias of node.aliases) {
        if (alias.contextArguments?.length) {
          syncTopo = false;
          break;
        }
      }
    }
  }

  // Concurrent same-key root Fetches need isolated merge (runSameKeyRootFetches).
  // A linear topo pass would change error/data merge semantics — stay on pump.
  if (!syncTopo || hasConcurrentSameKeyRoots(nodes, resolvedDependencies)) {
    return {
      nodes,
      dependencies: resolvedDependencies,
      topoOrder,
      mode: 'dataflow',
      concreteNodes,
    };
  }

  return {
    nodes,
    dependencies: resolvedDependencies,
    topoOrder,
    mode: 'syncTopo',
    concreteNodes,
  };
}

function isConcreteResolveToNode(node: QueryPlanNode): boolean {
  if (node.kind === 'Fetch') {
    return node.resolveToWrite != null;
  }
  if (node.kind === 'BatchFetch') {
    return node.resolveToBatch != null;
  }
  return false;
}

function firstConditionName(node: PlanDraftNode): string | undefined {
  if (node.kind === 'Condition') {
    return node.condition;
  }
  if (
    (node.kind === 'Island' ||
      node.kind === 'Fetch' ||
      node.kind === 'BatchFetch' ||
      node.kind === 'Subscription') &&
    node.continue
  ) {
    return firstConditionName(node.continue);
  }
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    for (const child of node.nodes) {
      const found = firstConditionName(child);
      if (found) {
        return found;
      }
    }
  }
  return undefined;
}

function findSubscription(
  node: PlanDraftNode,
): Extract<PlanDraftNode, { kind: 'Subscription' }> | null {
  if (node.kind === 'Subscription') {
    return node;
  }
  if (node.kind === 'Parallel' || node.kind === 'Sequence') {
    for (const child of node.nodes) {
      const found = findSubscription(child);
      if (found) {
        return found;
      }
    }
    return null;
  }
  if (node.kind === 'Condition') {
    return (
      (node.ifClause ? findSubscription(node.ifClause) : null) ??
      (node.elseClause ? findSubscription(node.elseClause) : null)
    );
  }
  return null;
}

function collectContinueFlattenPaths(node: PlanDraftNode, out: PathSegment[][]): void {
  if (node.kind === 'Fetch' || node.kind === 'Island') {
    if (node.flattenPaths?.length) {
      out.push(...node.flattenPaths);
    }
    return;
  }
  if (node.kind === 'BatchFetch') {
    for (const alias of node.aliases) {
      out.push(...alias.flattenPaths);
    }
    return;
  }
  if (node.kind === 'Parallel' || node.kind === 'Sequence') {
    for (const child of node.nodes) {
      collectContinueFlattenPaths(child, out);
    }
    return;
  }
  if (node.kind === 'Condition') {
    if (node.ifClause) {
      collectContinueFlattenPaths(node.ifClause, out);
    }
    if (node.elseClause) {
      collectContinueFlattenPaths(node.elseClause, out);
    }
  }
}

/**
 * Compile the build-time node tree into the execute plan.
 * The tree is not stored on the result.
 */
export function compileQueryPlanExecution(
  root: PlanDraftNode,
  planCtx?: PlanCtx,
): QueryPlanExecution {
  const subscription = findSubscription(root) ?? undefined;
  const continueFlattenPaths: PathSegment[][] = [];
  if (subscription?.continue) {
    collectContinueFlattenPaths(subscription.continue, continueFlattenPaths);
  }
  const continuePlan = subscription?.continue
    ? compileQueryPlanNodes(subscription.continue, undefined, {}, planCtx)
    : subscription
      ? compileQueryPlanNodes({ kind: 'Parallel', nodes: [] })
      : undefined;

  if (planHasCondition(root)) {
    const condition = firstConditionName(root) ?? '';
    const ifPlan = compileQueryPlanNodes(root, undefined, { [condition]: true }, planCtx);
    const elsePlan = compileQueryPlanNodes(root, undefined, { [condition]: false }, planCtx);
    return {
      ...elsePlan,
      subscription,
      continuePlan,
      continueFlattenPaths,
      branches: { condition, ifPlan, elsePlan },
    };
  }

  return {
    ...compileQueryPlanNodes(root, undefined, {}, planCtx),
    subscription,
    continuePlan,
    continueFlattenPaths,
  };
}

/** Empty execute plan for incomplete builds. */
export function emptyQueryPlanExecution(): QueryPlanExecution {
  return {
    ...compileQueryPlanNodes({ kind: 'Parallel', nodes: [] }),
    continueFlattenPaths: [],
  };
}

/**
 * Kahn topo order matching {@link buildQueryPlanDependencies}'s dependency edges.
 * Returns null on cycle (dependencies builder already rejects; belt-and-suspenders).
 */
function topologicalOrder(dependencies: QueryPlanDependencies): number[] | null {
  const n = dependencies.waits.length;
  const remaining = dependencies.waits.slice();
  const queue: number[] = [];
  for (let i = 0; i < n; i++) {
    if (remaining[i] === 0) {
      queue.push(i);
    }
  }
  const order: number[] = [];
  while (queue.length) {
    const i = queue.shift()!;
    order.push(i);
    for (const d of dependencies.dependents[i]!) {
      remaining[d]!--;
      if (remaining[d] === 0) {
        queue.push(d);
      }
    }
  }
  return order.length === n ? order : null;
}

function rootResponseKeys(node: Extract<PlanDraftNode, { kind: 'Fetch' }>): string[] {
  if (!node.rootField) {
    return [];
  }
  if (node.resolveToWrite) {
    return [];
  }
  if ((node.rootFields?.length ?? 0) > 1) {
    return node.rootFields!.map(field => field.alias?.value ?? field.name.value);
  }
  return [node.rootField.alias?.value ?? node.rootField.name.value];
}

function hasConcurrentSameKeyRoots(
  nodes: ScheduledNode[],
  dependencies: QueryPlanDependencies,
): boolean {
  const byKey = new Map<string, number[]>();
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    if (node.kind !== 'Fetch') {
      continue;
    }
    for (const key of rootResponseKeys(node)) {
      let list = byKey.get(key);
      if (!list) {
        list = [];
        byKey.set(key, list);
      }
      list.push(i);
    }
  }
  for (const indices of byKey.values()) {
    if (indices.length < 2) {
      continue;
    }
    for (let a = 0; a < indices.length; a++) {
      for (let b = a + 1; b < indices.length; b++) {
        const i = indices[a]!;
        const j = indices[b]!;
        if (!reaches(dependencies, i, j) && !reaches(dependencies, j, i)) {
          return true;
        }
      }
    }
  }
  return false;
}

function reaches(dependencies: QueryPlanDependencies, from: number, to: number): boolean {
  const seen = new Uint8Array(dependencies.waits.length);
  const stack = [from];
  seen[from] = 1;
  while (stack.length) {
    const i = stack.pop()!;
    for (const d of dependencies.dependents[i]!) {
      if (d === to) {
        return true;
      }
      if (!seen[d]) {
        seen[d] = 1;
        stack.push(d);
      }
    }
  }
  return false;
}

/** Test helper: concurrent same-key detection. */
export function queryPlanNeedsDataflowForSameKeyRoots(
  nodes: ScheduledNode[],
  dependencies: QueryPlanDependencies,
): boolean {
  return hasConcurrentSameKeyRoots(nodes, dependencies);
}
