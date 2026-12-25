import { QueryPlanner, type PlanNode } from '@graphql-hive/router-query-planner';
import { ROUTER_QP_OPTIONS } from '../routerQpOptions.js';

export type QpPlanQuality = {
  fetches: number;
  steps: number;
};

type FetchLike = {
  id: number;
  dependsOn: number[];
  completes?: number[];
};

function collectFetches(node: PlanNode | undefined, out: FetchLike[]): void {
  if (!node) return;
  if (node.kind === 'Fetch' || node.kind === 'BatchFetch') {
    out.push({
      id: node.id,
      dependsOn: node.dependsOn ?? [],
      completes: node.kind === 'BatchFetch' ? node.completes : [node.id],
    });
    return;
  }
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    for (const child of node.nodes) collectFetches(child, out);
    return;
  }
  if (node.kind === 'Flatten') {
    collectFetches(node.node, out);
    return;
  }
  if (node.kind === 'Defer') {
    collectFetches(node.primary.node ?? undefined, out);
    for (const deferred of node.deferred) {
      collectFetches(deferred.node, out);
    }
  }
}

export function qpPlanQuality(plan: { node?: PlanNode }): QpPlanQuality {
  const fetches: FetchLike[] = [];
  collectFetches(plan.node, fetches);
  const byId = new Map<number, FetchLike>();
  for (const fetch of fetches) {
    byId.set(fetch.id, fetch);
    for (const id of fetch.completes ?? []) {
      byId.set(id, fetch);
    }
  }
  const memo = new Map<number, number>();
  const depthOf = (id: number, stack: Set<number>): number => {
    const cached = memo.get(id);
    if (cached != null) return cached;
    const fetch = byId.get(id);
    if (!fetch || stack.has(id)) return 0;
    stack.add(id);
    let depth = 1;
    for (const dep of fetch.dependsOn) {
      depth = Math.max(depth, 1 + depthOf(dep, stack));
    }
    stack.delete(id);
    memo.set(id, depth);
    return depth;
  };
  let steps = 0;
  for (const fetch of fetches) {
    steps = Math.max(steps, depthOf(fetch.id, new Set()));
  }
  return { fetches: fetches.length, steps };
}

export function planWithRouterQp(
  supergraphSdl: string,
  query: string,
  operationName: string | null,
) {
  const planner = new QueryPlanner(supergraphSdl, ROUTER_QP_OPTIONS);
  return planner.plan(query, operationName, new Set(), 0);
}
