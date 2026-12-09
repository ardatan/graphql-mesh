import type { FieldNode, GraphQLSchema } from 'graphql';
import type { StitchingInfo } from '@graphql-tools/delegate';
import { flattenPlanControlFlow } from '../../planShape.js';
import { orRunIf } from '../../runIf.js';
import type { StitchPlanNode } from '../../types.js';
import { hopCompletesIdList } from '../optimize/foldHelpers.js';
import {
  resolveToBatchSourceSelection,
  resolveToHopSourceSchema,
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
  localFieldHopParentTypeName,
  parentTypeNamesCanShareRuntimeParent,
  preferParentTypeName,
} from './hopMeta.js';
import {
  indexHopsByCompletesId,
  localFieldHopContractKey,
  localFieldHopMergeWouldCreateDependsOnCycle,
} from './hopMetaMore.js';
import { hopHasAssignedScheduleIds, mergeLocalFieldHopScheduleMeta } from './mergeHopsMeta.js';

/**
 * @internal Exported for post-flatten coalesce schedule-meta regressions.
 */
export function mergeLocalFieldHopsForTest(
  schema: GraphQLSchema,
  existing: StitchPlanNode,
  incoming: StitchPlanNode,
  siblingHops?: ReadonlyArray<StitchPlanNode>,
): StitchPlanNode {
  const hopByCompletesId = siblingHops?.length ? indexHopsByCompletesId(siblingHops) : undefined;
  return mergeLocalFieldHops(schema, existing, incoming, hopByCompletesId);
}

export function mergeLocalFieldHops(
  schema: GraphQLSchema,
  existing: StitchPlanNode,
  incoming: StitchPlanNode,
  hopByCompletesId?: Map<string, { dependsOn?: string[] }>,
): StitchPlanNode {
  if (existing.kind === 'Island' && incoming.kind === 'Island') {
    const mergedContinue =
      existing.continue && incoming.continue
        ? ({
            kind: 'Parallel' as const,
            nodes: [existing.continue, incoming.continue],
          } satisfies StitchPlanNode)
        : (existing.continue ?? incoming.continue);
    return mergeLocalFieldHopScheduleMeta(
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
    existing.kind === 'Fetch' &&
    incoming.kind === 'Fetch' &&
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
          } satisfies StitchPlanNode)
        : (existing.continue ?? incoming.continue);
    return mergeLocalFieldHopScheduleMeta(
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
    existing.kind === 'BatchFetch' &&
    incoming.kind === 'BatchFetch' &&
    existing.resolveToBatch &&
    incoming.resolveToBatch
  ) {
    // Check original schedules before mergeLocalFieldHopScheduleMeta strips
    // self completesIds from dependsOn (which would hide A↔B and A→X→B cycles).
    if (localFieldHopMergeWouldCreateDependsOnCycle(existing, incoming, hopByCompletesId)) {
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
              sourceSchema: resolveToHopSourceSchema(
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
          } satisfies StitchPlanNode)
        : (existing.continue ?? incoming.continue);
    const rootField: FieldNode = {
      ...rtb.rootField,
      selectionSet: sourceSelection.selections.length ? sourceSelection : undefined,
    };
    const merged = mergeLocalFieldHopScheduleMeta(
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
export function coalesceOverlappingParallelHops(
  schema: GraphQLSchema,
  node: StitchPlanNode,
  opts?: { preserveMutationSlots?: boolean },
): StitchPlanNode {
  if (node.kind === 'Parallel') {
    return {
      kind: 'Parallel',
      nodes: mergeOverlappingLocalFieldHops(
        schema,
        node.nodes.map(child => coalesceOverlappingParallelHops(schema, child, opts)),
        opts,
      ),
    };
  }
  if (node.kind === 'Sequence') {
    return {
      kind: 'Sequence',
      nodes: node.nodes.map(child => coalesceOverlappingParallelHops(schema, child, opts)),
    };
  }
  if (node.kind === 'Condition') {
    return {
      ...node,
      ifClause: node.ifClause
        ? coalesceOverlappingParallelHops(schema, node.ifClause, opts)
        : undefined,
      elseClause: node.elseClause
        ? coalesceOverlappingParallelHops(schema, node.elseClause, opts)
        : undefined,
    };
  }
  if (
    (node.kind === 'Fetch' ||
      node.kind === 'BatchFetch' ||
      node.kind === 'Island' ||
      node.kind === 'Subscription') &&
    node.continue
  ) {
    return {
      ...node,
      continue: coalesceOverlappingParallelHops(schema, node.continue, opts),
    };
  }
  return node;
}

/**
 * Final PlanTransform: flatten control-flow then coalesce overlapping local
 * hops. Mutations keep post-deps slots separate (document-order gates vs middle).
 */
export function flattenAndCoalescePlanHops(
  node: StitchPlanNode,
  _stitchingInfo: StitchingInfo,
  planCtx: PlanCtx,
): StitchPlanNode {
  return coalesceOverlappingParallelHops(planCtx.schema, flattenPlanControlFlow(node), {
    preserveMutationSlots: planCtx.operation?.operation === 'mutation',
  });
}

export function mergeOverlappingLocalFieldHops(
  schema: GraphQLSchema,
  nodes: StitchPlanNode[],
  opts?: { preserveMutationSlots?: boolean },
): StitchPlanNode[] {
  if (nodes.length < 2) {
    return nodes;
  }
  // Full sibling graph for transitive BatchFetch coalesce cycle checks.
  const hopByCompletesId = indexHopsByCompletesId(nodes);
  const out: StitchPlanNode[] = [];
  const indicesByKey = new Map<string, number[]>();
  for (const node of nodes) {
    const key = localFieldHopContractKey(node);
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
        hopHasAssignedScheduleIds(existing) &&
        hopHasAssignedScheduleIds(node)
      ) {
        continue;
      }
      if (
        parentTypeNamesCanShareRuntimeParent(
          schema,
          localFieldHopParentTypeName(existing),
          localFieldHopParentTypeName(node),
        )
      ) {
        const next = mergeLocalFieldHops(schema, existing, node, hopByCompletesId);
        // Cycle-guarded BatchFetch merge can refuse; keep both slots.
        if (next === existing && hopHasAssignedScheduleIds(node)) {
          continue;
        }
        out[existingIdx] = next;
        // Keep index fresh so later merges see updated dependsOn/completesIds.
        if (next.kind === 'Fetch' || next.kind === 'BatchFetch' || next.kind === 'Island') {
          for (const id of hopCompletesIdList(next)) {
            hopByCompletesId.set(id, next);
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
