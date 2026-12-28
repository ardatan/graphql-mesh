import type { Subschema } from '@graphql-tools/delegate';
import { selectionHasContextArguments } from '../../contextArguments.js';
import { collectExecutableNodes } from '../../planDependencies.js';
import type { PlanDraftNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { isLeafOnlySelection } from '../stampExecuteFacts.js';
import { expandFoldableToEntityFetches, groupCanTrueBatchHttp } from './foldCore.js';
import { isFoldableEntityNode, nodeCompletesIdList } from './foldHelpers.js';
import type { ExecutableNode, FoldableEntityNode } from './nodeTypes.js';
import { collapseSameSubschemaEntityFetches } from './peelCore.js';

/** Plan nodes that are sent to a subgraph as one request. */
interface PlannedRequest {
  nodes: ExecutableNode[];
  /** Set for entity fetches only. */
  subschema: Subschema | undefined;
  /** Run condition shared by all fetches. Undefined when the request cannot be combined. */
  condition: string | undefined;
  dependsOn: Set<PlannedRequest>;
  /** Everything that has to finish first, including indirect dependencies. */
  waitsFor: Set<PlannedRequest>;
  step: number;
}

/**
 * Mark entity fetches to one subgraph that wait for different fetches as one group.
 *
 * The fetches stay separate in the plan. Execute sends the fetches of a group in one request when
 * they are ready at the same time, and decides at run time whether a ready fetch waits for the
 * others (see `execute/combine/`). Two requests join a group only if no fetch that needs one of
 * them has to start later because of that, so the plan never gets more steps. Requests in the
 * same step are tried first.
 */
export function combineIndependentFetches(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  const nodes: ExecutableNode[] = [];
  collectExecutableNodes(root, nodes, {});
  if (nodes.filter(isFoldableEntityNode).length < 2) {
    return root;
  }
  const requests = toRequests(nodes, planCtx);
  if (!updateWaits(requests)) {
    return root;
  }
  const before = requests.length;
  combineRequests(requests, planCtx, true);
  combineRequests(requests, planCtx, false);
  if (requests.length === before) {
    return root;
  }
  let group = 0;
  for (const request of requests) {
    if (request.nodes.length > 1) {
      for (const node of request.nodes) {
        (node as FoldableEntityNode).combineGroup = group;
      }
      group++;
    }
  }
  return root;
}

function toRequests(nodes: ExecutableNode[], planCtx: PlanCtx): PlannedRequest[] {
  const byCompletedId = new Map<string, PlannedRequest>();
  const requests = nodes.map(node => {
    const request: PlannedRequest = {
      nodes: [node],
      subschema: isFoldableEntityNode(node) ? node.subschema : undefined,
      condition: isFoldableEntityNode(node) ? sharedCondition(node, planCtx) : undefined,
      dependsOn: new Set(),
      waitsFor: new Set(),
      step: 0,
    };
    for (const id of nodeCompletesIdList(node)) {
      byCompletedId.set(id, request);
    }
    return request;
  });
  nodes.forEach((node, i) => {
    for (const id of node.dependsOn ?? []) {
      const dependency = byCompletedId.get(id);
      if (dependency && dependency !== requests[i]) {
        requests[i]!.dependsOn.add(dependency);
      }
    }
  });
  return requests;
}

/**
 * The executor sends the parts of a combined fetch separately when a run condition switches one of
 * them off, so only fetches with the same condition are combined. `@context` arguments are bound
 * per fetch and need their own request.
 */
function sharedCondition(node: FoldableEntityNode, planCtx: PlanCtx): string | undefined {
  const fetches = expandFoldableToEntityFetches(node);
  const conditions = new Set(fetches.map(f => JSON.stringify(f.runIf ?? node.runIf ?? null)));
  if (
    conditions.size !== 1 ||
    fetches.some(f =>
      selectionHasContextArguments(
        planCtx.stitchingInfo,
        f.subschema,
        f.entityTypeName,
        f.selectionSet,
      ),
    )
  ) {
    return undefined;
  }
  return [...conditions][0];
}

function combineRequests(requests: PlannedRequest[], planCtx: PlanCtx, sameStep: boolean): void {
  for (let i = 0; i < requests.length; i++) {
    for (let j = i + 1; j < requests.length; j++) {
      const a = requests[i]!;
      const b = requests[j]!;
      if (
        a.condition == null ||
        a.condition !== b.condition ||
        a.subschema !== b.subschema ||
        (sameStep && a.step !== b.step) ||
        a.waitsFor.has(b) ||
        b.waitsFor.has(a) ||
        delaysDependents(requests, a, b) ||
        delaysDependents(requests, b, a) ||
        !sentAsOneRequest([...a.nodes, ...b.nodes] as FoldableEntityNode[], planCtx)
      ) {
        continue;
      }
      a.nodes.push(...b.nodes);
      for (const dependency of b.dependsOn) {
        a.dependsOn.add(dependency);
      }
      requests.splice(j, 1);
      for (const request of requests) {
        if (request.dependsOn.delete(b)) {
          request.dependsOn.add(a);
        }
      }
      updateWaits(requests);
      // `a` has new dependencies and dependents, so pairs that were refused can fit now.
      j = i;
    }
  }
}

/** Whether a fetch that needs `request` starts later when `request` also waits for `other`'s dependencies. */
function delaysDependents(
  requests: PlannedRequest[],
  request: PlannedRequest,
  other: PlannedRequest,
): boolean {
  for (const dependency of other.waitsFor) {
    if (!request.waitsFor.has(dependency)) {
      return requests.some(r => r.dependsOn.has(request) && !r.waitsFor.has(other));
    }
  }
  return false;
}

/** Same rules as `executeBatchFetchNode`: other shapes are sent as one request per part. */
function sentAsOneRequest(nodes: FoldableEntityNode[], planCtx: PlanCtx): boolean {
  if (!groupCanTrueBatchHttp(nodes)) {
    return false;
  }
  const combined = collapseSameSubschemaEntityFetches(
    planCtx.stitchingInfo,
    nodes.flatMap(expandFoldableToEntityFetches),
    planCtx,
  );
  if (combined.kind !== 'BatchFetch') {
    return combined.kind === 'Fetch';
  }
  const { aliases } = combined;
  return (
    aliases.some(a => a.entityTypeName !== aliases[0]!.entityTypeName) ||
    aliases.every(a => isLeafOnlySelection(a.selectionSet))
  );
}

/** Recomputes `waitsFor` and `step`. Returns false when the dependencies form a cycle. */
function updateWaits(requests: PlannedRequest[]): boolean {
  const done = new Set<PlannedRequest>();
  const visiting = new Set<PlannedRequest>();
  const visit = (request: PlannedRequest): boolean => {
    if (done.has(request)) {
      return true;
    }
    if (visiting.has(request)) {
      return false;
    }
    visiting.add(request);
    const waitsFor = new Set<PlannedRequest>();
    let step = 0;
    for (const dependency of request.dependsOn) {
      if (!visit(dependency)) {
        return false;
      }
      waitsFor.add(dependency);
      for (const indirect of dependency.waitsFor) {
        waitsFor.add(indirect);
      }
      step = Math.max(step, dependency.step + 1);
    }
    request.waitsFor = waitsFor;
    request.step = step;
    done.add(request);
    return true;
  };
  return requests.every(visit);
}
