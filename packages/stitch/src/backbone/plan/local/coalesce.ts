import type { FieldNode, GraphQLSchema } from 'graphql';
import { flattenPlanControlFlow } from '../../planShape.js';
import { orRunIf } from '../../runIf.js';
import type { QueryPlanBuildNode } from '../../types.js';
import { nodeCompletesIdList } from '../optimize/foldHelpers.js';
import {
  resolveToBatchSourceSelection,
  resolveToNodeSourceSchema,
  resolveToSourceSelection,
} from '../resolveTo/config.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import {
  batchClientWithOccurrenceRunIfGates,
  clientFieldWithOccurrenceRunIfGates,
} from '../selection/gatedMore.js';
import { fieldNodeWithOccurrenceRunIfGates } from '../selection/gatedWrapMerge.js';
import { mergeFieldNodes } from '../selection/mergeFieldNodes.js';
import {
  mergeLocalFieldNodeDependencyMeta,
  nodeHasAssignedDependencyIds,
} from './mergeNodesMeta.js';
import {
  localFieldNodeParentTypeName,
  parentTypeNamesCanShareRuntimeParent,
  preferParentTypeName,
} from './nodeMeta.js';
import {
  indexNodesByCompletesId,
  localFieldNodeContractKey,
  localFieldNodeMergeWouldCreateDependsOnCycle,
} from './nodeMetaMore.js';

/**
 * @internal Exported for post-flatten coalesce dependencies-meta regressions.
 */
export function mergeLocalFieldNodesForTest(
  schema: GraphQLSchema,
  existing: QueryPlanBuildNode,
  incoming: QueryPlanBuildNode,
  siblingNodes?: ReadonlyArray<QueryPlanBuildNode>,
): QueryPlanBuildNode {
  const nodeByCompletesId = siblingNodes?.length
    ? indexNodesByCompletesId(siblingNodes)
    : undefined;
  return mergeLocalFieldNodes(schema, existing, incoming, nodeByCompletesId);
}

export function mergeLocalFieldNodes(
  schema: GraphQLSchema,
  existing: QueryPlanBuildNode,
  incoming: QueryPlanBuildNode,
  nodeByCompletesId?: Map<string, { dependsOn?: string[] }>,
): QueryPlanBuildNode {
  if (existing.kind === 'IslandNode' && incoming.kind === 'IslandNode') {
    const mergedContinue =
      existing.continue && incoming.continue
        ? ({
            kind: 'Parallel' as const,
            nodes: [existing.continue, incoming.continue],
          } satisfies QueryPlanBuildNode)
        : (existing.continue ?? incoming.continue);
    return mergeLocalFieldNodeDependencyMeta(
      {
        ...existing,
        parentTypeName:
          preferParentTypeName(schema, existing.parentTypeName, incoming.parentTypeName) ??
          existing.parentTypeName,
        fieldNode: mergeFieldNodes(
          fieldNodeWithOccurrenceRunIfGates(existing),
          fieldNodeWithOccurrenceRunIfGates(incoming),
        ),
        runIf: orRunIf(existing.runIf, incoming.runIf),
        continue: mergedContinue,
      },
      [existing, incoming],
    );
  }
  if (
    existing.kind === 'FetchNode' &&
    incoming.kind === 'FetchNode' &&
    existing.resolveToWrite &&
    incoming.resolveToWrite
  ) {
    const mergedClient = mergeFieldNodes(
      clientFieldWithOccurrenceRunIfGates(existing),
      clientFieldWithOccurrenceRunIfGates(incoming),
    );
    const rtw = existing.resolveToWrite;
    // Rebuild with classic options so sourceSelectionSet / resultType /
    // valueKeyField survive overlapping LocalField merges.
    const sourceSelection = resolveToSourceSelection(mergedClient.selectionSet, {
      result: rtw.resultSelection ? undefined : rtw.resultPath,
      resultSelection: rtw.resultSelection,
      sourceSelectionSet: rtw.sourceSelectionSet,
      resultType: rtw.resultType,
      valueKeyField: rtw.valueKeyField,
    });
    const mergedContinue =
      existing.continue && incoming.continue
        ? ({
            kind: 'Parallel' as const,
            nodes: [existing.continue, incoming.continue],
          } satisfies QueryPlanBuildNode)
        : (existing.continue ?? incoming.continue);
    return mergeLocalFieldNodeDependencyMeta(
      {
        ...existing,
        parentTypeName:
          preferParentTypeName(schema, existing.parentTypeName, incoming.parentTypeName) ??
          existing.parentTypeName,
        rootField: {
          ...existing.rootField!,
          selectionSet: sourceSelection.selections.length ? sourceSelection : undefined,
        },
        selectionSet: sourceSelection,
        resolveToWrite: {
          ...rtw,
          clientFieldNode: mergedClient,
        },
        runIf: orRunIf(existing.runIf, incoming.runIf),
        continue: mergedContinue,
      },
      [existing, incoming],
    );
  }
  if (
    existing.kind === 'BatchFetchNode' &&
    incoming.kind === 'BatchFetchNode' &&
    existing.resolveToBatch &&
    incoming.resolveToBatch
  ) {
    // Check original schedules before mergeLocalFieldNodeDependencyMeta strips
    // self completesIds from dependsOn (which would hide A↔B and A→X→B cycles).
    if (localFieldNodeMergeWouldCreateDependsOnCycle(existing, incoming, nodeByCompletesId)) {
      return existing;
    }
    const mergedClient = mergeFieldNodes(
      batchClientWithOccurrenceRunIfGates(existing),
      batchClientWithOccurrenceRunIfGates(incoming),
    );
    const rtb = existing.resolveToBatch;
    const sourceSelection =
      rtb.sourceSelectionSet || rtb.resultSelection
        ? resolveToSourceSelection(mergedClient.selectionSet, {
            result: rtb.resultSelection ? undefined : rtb.resultPath,
            resultSelection: rtb.resultSelection,
            sourceSelectionSet: rtb.sourceSelectionSet,
            resultType: rtb.resultType,
            valueKeyField: rtb.valueKeyField,
          })
        : resolveToBatchSourceSelection(
            mergedClient.selectionSet,
            rtb.resultPath,
            rtb.valueKeyField,
            {
              schema,
              sourceSchema: resolveToNodeSourceSchema(
                existing.subschema,
                rtb.sourceTypeName,
                rtb.rootField.name.value,
              ),
              sourceTypeName: rtb.sourceTypeName,
              sourceFieldName: rtb.rootField.name.value,
              targetTypeName: rtb.parentTypeName,
              targetFieldName: rtb.clientFieldNode?.name.value ?? rtb.responseKey,
              // Only the configured resultType - never infer gatewayReturnTypeName
              // (scalar Book.tag → tags:[String] must not become `... on String`).
              resultType: rtb.resultType,
            },
          );
    const mergedContinue =
      existing.continue && incoming.continue
        ? ({
            kind: 'Parallel' as const,
            nodes: [existing.continue, incoming.continue],
          } satisfies QueryPlanBuildNode)
        : (existing.continue ?? incoming.continue);
    const rootField: FieldNode = {
      ...rtb.rootField,
      selectionSet: sourceSelection.selections.length ? sourceSelection : undefined,
    };
    const merged = mergeLocalFieldNodeDependencyMeta(
      {
        ...existing,
        aliases: existing.aliases.map((alias, i) =>
          i === 0
            ? {
                ...alias,
                selectionSet: sourceSelection,
              }
            : alias,
        ),
        resolveToBatch: {
          ...rtb,
          rootField,
          clientFieldNode: mergedClient,
        },
        runIf: orRunIf(existing.runIf, incoming.runIf),
        continue: mergedContinue,
      },
      [existing, incoming],
    );
    return merged;
  }
  return existing;
}

/** Recursively coalesce Parallel siblings that share a local-field contract. */
export function coalesceOverlappingParallelNodes(
  schema: GraphQLSchema,
  node: QueryPlanBuildNode,
  opts?: { preserveMutationSlots?: boolean },
): QueryPlanBuildNode {
  if (node.kind === 'Parallel') {
    return {
      kind: 'Parallel',
      nodes: mergeOverlappingLocalFieldNodes(
        schema,
        node.nodes.map(child => coalesceOverlappingParallelNodes(schema, child, opts)),
        opts,
      ),
    };
  }
  if (node.kind === 'Sequence') {
    return {
      kind: 'Sequence',
      nodes: node.nodes.map(child => coalesceOverlappingParallelNodes(schema, child, opts)),
    };
  }
  if (node.kind === 'ConditionNode') {
    return {
      ...node,
      ifClause: node.ifClause
        ? coalesceOverlappingParallelNodes(schema, node.ifClause, opts)
        : undefined,
      elseClause: node.elseClause
        ? coalesceOverlappingParallelNodes(schema, node.elseClause, opts)
        : undefined,
    };
  }
  if (
    (node.kind === 'FetchNode' ||
      node.kind === 'BatchFetchNode' ||
      node.kind === 'IslandNode' ||
      node.kind === 'SubscriptionNode') &&
    node.continue
  ) {
    return {
      ...node,
      continue: coalesceOverlappingParallelNodes(schema, node.continue, opts),
    };
  }
  return node;
}

/**
 * Final PlanTransform: flatten control-flow then coalesce overlapping local
 * nodes. Mutations keep post-deps slots separate (document-order gates vs middle).
 */
export function flattenAndCoalescePlanNodes(
  node: QueryPlanBuildNode,
  planCtx: PlanCtx,
): QueryPlanBuildNode {
  return coalesceOverlappingParallelNodes(planCtx.schema, flattenPlanControlFlow(node), {
    preserveMutationSlots: planCtx.operation.operation === 'mutation',
  });
}

export function mergeOverlappingLocalFieldNodes(
  schema: GraphQLSchema,
  nodes: QueryPlanBuildNode[],
  opts?: { preserveMutationSlots?: boolean },
): QueryPlanBuildNode[] {
  if (nodes.length < 2) {
    return nodes;
  }
  // Full sibling graph for transitive BatchFetch coalesce cycle checks.
  const nodeByCompletesId = indexNodesByCompletesId(nodes);
  const out: QueryPlanBuildNode[] = [];
  const indicesByKey = new Map<string, number[]>();
  for (const node of nodes) {
    const key = localFieldNodeContractKey(node);
    if (!key) {
      out.push(node);
      continue;
    }
    const idxs = indicesByKey.get(key) ?? [];
    let merged = false;
    for (const existingIdx of idxs) {
      const existing = out[existingIdx]!;
      // After dependsOn assignment, mutation slots must stay distinct — merging
      // gates can reorder relative to intervening fields (change/middle/change).
      if (
        opts?.preserveMutationSlots &&
        nodeHasAssignedDependencyIds(existing) &&
        nodeHasAssignedDependencyIds(node)
      ) {
        continue;
      }
      if (
        parentTypeNamesCanShareRuntimeParent(
          schema,
          localFieldNodeParentTypeName(existing),
          localFieldNodeParentTypeName(node),
        )
      ) {
        const next = mergeLocalFieldNodes(schema, existing, node, nodeByCompletesId);
        // Cycle-guarded BatchFetch merge can refuse; keep both slots.
        if (next === existing && nodeHasAssignedDependencyIds(node)) {
          continue;
        }
        out[existingIdx] = next;
        // Keep index fresh so later merges see updated dependsOn/completesIds.
        if (
          next.kind === 'FetchNode' ||
          next.kind === 'BatchFetchNode' ||
          next.kind === 'IslandNode'
        ) {
          for (const id of nodeCompletesIdList(next)) {
            nodeByCompletesId.set(id, next);
          }
        }
        merged = true;
        break;
      }
    }
    if (!merged) {
      indicesByKey.set(key, [...idxs, out.length]);
      out.push(node);
    }
  }
  return out;
}
