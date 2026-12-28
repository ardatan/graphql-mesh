import { handleMaybePromise } from '@whatwg-node/promise-helpers';
import type { MaybePromise } from '@whatwg-node/promise-helpers';
import { isNodeNeeded } from '../../runIf.js';
import type { BackboneExecutionContext, QueryPlanNode, QueryPlanNodes } from '../../types.js';
import { collectAliasParents, executeBatchFetchNode } from '../batchFetchNode.js';
import { executeCompiledBatchFetch, tryCompileBatchFetch } from '../compiledBatch.js';
import { registerReuseProducer } from '../entityReuse.js';
import { executeFetchNode } from '../fetchNode.js';
import { waitForGroup } from './likelihood.js';

type EntityNode = Extract<QueryPlanNode, { kind: 'Fetch' | 'BatchFetch' }>;

interface GroupIndex {
  /** Group of each node, or -1. */
  groupOf: number[];
  members: number[][];
}

const indexes = new WeakMap<QueryPlanNodes, GroupIndex | null>();

function groupIndex(execution: QueryPlanNodes): GroupIndex | null {
  let index = indexes.get(execution);
  if (index === undefined) {
    index = null;
    if (execution.combinedRequests?.length) {
      const groupOf = execution.nodes.map(node =>
        node.kind === 'Fetch' || node.kind === 'BatchFetch' ? (node.combineGroup ?? -1) : -1,
      );
      const members: number[][] = execution.combinedRequests.map(() => []);
      groupOf.forEach((group, i) => {
        if (group >= 0) {
          members[group]!.push(i);
        }
      });
      index = { groupOf, members };
    }
    indexes.set(execution, index);
  }
  return index;
}

/** True when the fetch has at least one entity to send. */
export function nodeHasEntities(node: QueryPlanNode, ctx: BackboneExecutionContext): boolean {
  if (node.kind === 'BatchFetch') {
    return node.aliases.some(
      alias => collectAliasParents(ctx, alias.entityTypeName, alias.flattenPaths).length > 0,
    );
  }
  if (node.kind === 'Fetch' && node.entityTypeName && node.flattenPaths?.length) {
    return collectAliasParents(ctx, node.entityTypeName, node.flattenPaths).length > 0;
  }
  return false;
}

/**
 * The nodes of a group to start now, or `undefined` when the ready ones keep waiting.
 * A node whose request is already on its way through prefetch counts as ready.
 */
export function groupNodesToStart(
  execution: QueryPlanNodes,
  ctx: BackboneExecutionContext,
  index: number,
  isReady: (index: number) => boolean,
  isDone: (index: number) => boolean,
): number[] | undefined {
  const groups = groupIndex(execution);
  const group = groups?.groupOf[index] ?? -1;
  if (!groups || group < 0) {
    return [index];
  }
  const members = groups.members[group]!;
  const ready = members.filter(isReady);
  const later = members.filter(i => !isDone(i) && !ready.includes(i));
  // Excluded fetches take part in the decision to wait, so the others are combined as before.
  // With at most one fetch left to send, there is nothing to wait for.
  const canShare = () => {
    let needed = 0;
    for (const i of members) {
      if (!isDone(i) && isNodeNeeded(execution.nodes[i]!, ctx) && ++needed > 1) {
        return true;
      }
    }
    return false;
  };
  if (later.length && canShare()) {
    const nodes = execution.nodes;
    const readyNodes = ready.map(i => nodes[i] as EntityNode);
    if (
      waitForGroup(
        ctx,
        readyNodes,
        later.map(i => nodes[i] as EntityNode),
        readyNodes.some(node => nodeHasEntities(node, ctx)),
      )
    ) {
      return undefined;
    }
  }
  return ready;
}

/** Send the fetches of one group in a single request. */
export function runCombinedRequest(
  execution: QueryPlanNodes,
  group: number,
  ctx: BackboneExecutionContext,
): MaybePromise<void> {
  const node = execution.combinedRequests![group]!;
  const run =
    node.kind === 'Fetch'
      ? executeFetchNode(node, ctx)
      : node.kind === 'BatchFetch'
        ? (() => {
            const compiled = node.runIf == null ? tryCompileBatchFetch(node) : null;
            return compiled
              ? executeCompiledBatchFetch(compiled, ctx)
              : executeBatchFetchNode(node, ctx);
          })()
        : undefined;
  // Later fetches reuse a member by that member's id, not by the combined request's id.
  return handleMaybePromise(
    () => run,
    () => {
      for (const index of groupIndex(execution)?.members[group] ?? []) {
        const member = execution.nodes[index]!;
        if (member.kind === 'BatchFetch') {
          for (const alias of member.aliases) {
            registerReuseProducer(
              ctx,
              member.id,
              collectAliasParents(ctx, alias.entityTypeName, alias.flattenPaths),
            );
          }
        } else if (
          member.kind === 'Fetch' &&
          member.entityTypeName &&
          member.flattenPaths?.length
        ) {
          registerReuseProducer(
            ctx,
            member.id,
            collectAliasParents(ctx, member.entityTypeName, member.flattenPaths),
          );
        }
      }
    },
  );
}

/**
 * Run the nodes in `started` and call `done(index)` as each one finishes. Nodes of one group share
 * one request. A node of that group without entities finishes at once, so the fetches that need
 * only its result do not wait for the request.
 */
export function runGroupOrNodes(
  execution: QueryPlanNodes,
  started: number[],
  ctx: BackboneExecutionContext,
  runNode: (index: number) => MaybePromise<void>,
  done: (index: number, result: MaybePromise<void>) => void,
): void {
  const groups = groupIndex(execution);
  const pending = new Map<number, number[]>();
  for (const index of started) {
    if (!isNodeNeeded(execution.nodes[index]!, ctx)) {
      done(index, undefined);
      continue;
    }
    const group = groups?.groupOf[index] ?? -1;
    if (group < 0) {
      done(index, runNode(index));
      continue;
    }
    const members = pending.get(group);
    if (members) {
      members.push(index);
    } else {
      pending.set(group, [index]);
    }
  }
  for (const [group, members] of pending) {
    // One request only when every fetch of the group starts now. A fetch that already ran on its
    // own would otherwise be sent again inside the combined request.
    // Excluded fetches are never sent on their own. The combined request may still load their
    // fields, which costs no extra request.
    const wholeGroup = groups!.members[group]!.every(
      i => members.includes(i) || !isNodeNeeded(execution.nodes[i]!, ctx),
    );
    if (!wholeGroup || members.length < 2) {
      for (const index of members) {
        done(index, runNode(index));
      }
      continue;
    }
    const sending = members.filter(index => nodeHasEntities(execution.nodes[index]!, ctx));
    for (const index of members) {
      if (!sending.includes(index)) {
        done(index, undefined);
      }
    }
    if (sending.length === 1) {
      done(sending[0]!, runNode(sending[0]!));
      continue;
    }
    if (!sending.length) {
      continue;
    }
    const result = runCombinedRequest(execution, group, ctx);
    for (const index of sending) {
      done(
        index,
        handleMaybePromise(
          () => result,
          () => undefined,
        ),
      );
    }
  }
}

/** The ready nodes that should start now. A group that keeps waiting is left out. */
export function nodesReadyToStart(
  execution: QueryPlanNodes,
  ctx: BackboneExecutionContext,
  ready: readonly number[],
  isReady: (index: number) => boolean,
  isDone: (index: number) => boolean,
): number[] {
  const starting: number[] = [];
  const seen = new Set<number>();
  for (const index of ready) {
    if (seen.has(index)) {
      continue;
    }
    const nodes = groupNodesToStart(execution, ctx, index, isReady, isDone);
    if (!nodes) {
      continue;
    }
    for (const node of nodes) {
      if (!seen.has(node) && isReady(node)) {
        seen.add(node);
        starting.push(node);
      }
    }
  }
  return starting;
}
