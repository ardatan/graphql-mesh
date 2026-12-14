import { Kind, OperationTypeNode, type GraphQLSchema } from 'graphql';
import type { StitchingInfo } from '@graphql-tools/delegate';
import { orRunIf } from '../../runIf.js';
import type { QueryPlanBuildNode } from '../../types.js';
import { OVERRIDE_LABELS_CONTEXT_KEY } from '../constants.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { fieldNodeWithOccurrenceRunIfGates } from '../selection/gatedWrapMerge.js';
import { mergeFieldNodes } from '../selection/mergeFieldNodes.js';
import { tryUnionEntityFetches } from './dependsOnCore.js';
import {
  coalesceFetchKey,
  entityBatchKey,
  entityTypeKey,
  fetchMergeCompatKey,
  selectionSetKey,
  subschemaObjectId,
} from './fetchKeys.js';
import { expandFoldableToEntityFetches, withFoldDependencyMeta } from './foldCore.js';
import {
  coalesceSamePathEntityFields,
  tryBatchWithinSequence,
  tryCrossBatchSequences,
} from './packCore.js';
import { fetchFlattenPaths, islandFlattenPaths, pathsHaveNesting } from './paths.js';
import { collapseSameSubschemaEntityFetches } from './peelCore.js';
import { mergeMultiPathFetches } from './peelMore.js';

/**
 * @internal Exported for Parallel optimizer regressions (seenExact / union-refuse).
 * Runs the same cleanup `buildQueryPlan` applies after planning.
 */
export function optimizeQueryPlanForTest(
  node: QueryPlanBuildNode,
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
): QueryPlanBuildNode {
  return optimizeQueryPlanNode(node, {
    schema,
    stitchingInfo,
    incompleteReasons: new Set<string>(),
    context: {
      [OVERRIDE_LABELS_CONTEXT_KEY]: new Set<string>(),
    },
    planVars: Object.create(null),
    operation: {
      kind: Kind.OPERATION_DEFINITION,
      operation: OperationTypeNode.QUERY,
      selectionSet: { kind: Kind.SELECTION_SET, selections: [] },
    },
    fragments: Object.create(null),
    fieldNodesByFieldOverlay: Object.create(null),
    resolveToRssRemaps: new Map(),
  });
}

/**
 * @internal Exported for BatchFetch re-expand dependencies-meta regressions.
 * Expands a BatchFetch into entity Fetches the same way late fold does.
 */
export function expandBatchFetchForTest(
  node: Extract<QueryPlanBuildNode, { kind: 'BatchFetchNode' }>,
): Array<Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>> {
  return expandFoldableToEntityFetches(node);
}

/**
 * @internal Exported for same-subschema ordinary+contextual fold regressions.
 * Applies the same withFoldDependencyMeta wrap late fold uses after collapse.
 */
export function collapseSameSubschemaEntityFetchesForTest(
  stitchingInfo: StitchingInfo,
  group: Array<Extract<QueryPlanBuildNode, { kind: 'FetchNode' }> & { entityTypeName: string }>,
): QueryPlanBuildNode {
  return withFoldDependencyMeta(collapseSameSubschemaEntityFetches(stitchingInfo, group), group);
}

/**
 * Plan cleanup:
 * - Flatten nested Sequence/Parallel of the same kind (except Parallel root
 *   fan-outs that must keep sameKey isolation)
 * - Drop exact-duplicate Fetches left by double nested planning
 */
export function optimizeQueryPlanNode(
  node: QueryPlanBuildNode,
  planCtx: PlanCtx,
): QueryPlanBuildNode {
  const stitchingInfo = planCtx.stitchingInfo;
  if (
    node.kind === 'IslandNode' ||
    node.kind === 'SubscriptionNode' ||
    ((node.kind === 'FetchNode' || node.kind === 'BatchFetchNode') && node.continue)
  ) {
    return node.continue
      ? {
          ...node,
          continue: optimizeQueryPlanNode(node.continue, planCtx),
        }
      : node;
  }
  if (node.kind === 'ConditionNode') {
    return {
      ...node,
      ifClause: node.ifClause ? optimizeQueryPlanNode(node.ifClause, planCtx) : undefined,
      elseClause: node.elseClause ? optimizeQueryPlanNode(node.elseClause, planCtx) : undefined,
    };
  }
  if (node.kind !== 'Sequence' && node.kind !== 'Parallel') {
    return node;
  }

  const kind = node.kind;
  const hasRootFetch = (n: QueryPlanBuildNode): boolean => {
    if (n.kind === 'FetchNode') {
      return Boolean(n.rootField);
    }
    if (n.kind === 'Parallel' || n.kind === 'Sequence') {
      return n.nodes.some(hasRootFetch);
    }
    if (n.kind === 'ConditionNode') {
      return (
        (n.ifClause != null && hasRootFetch(n.ifClause)) ||
        (n.elseClause != null && hasRootFetch(n.elseClause))
      );
    }
    if (n.kind === 'IslandNode') {
      return true;
    }
    return false;
  };
  const flat: QueryPlanBuildNode[] = [];
  for (const child of node.nodes.map(c => optimizeQueryPlanNode(c, planCtx))) {
    // Do not flatten Parallel groups that contain root Fetches - shared-root
    // sameKey isolation (account vs chat) requires each alias's fan-out to stay
    // in its own Parallel unit.
    if (child.kind === kind && !(kind === 'Parallel' && hasRootFetch(child))) {
      flat.push(...child.nodes);
    } else {
      flat.push(child);
    }
  }

  // Parallel: union same-subgraph entity types across paths/selections first
  // (inStock∥shippingEstimate, multi-path inventory), then multi-path merge
  // for identical selections that did not union.
  const coalesced: QueryPlanBuildNode[] = [];
  if (kind === 'Parallel') {
    const byType = new Map<string, Array<Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>>>();
    const nonEntity: QueryPlanBuildNode[] = [];
    for (const child of flat) {
      if (child.kind !== 'FetchNode' || !entityTypeKey(child)) {
        nonEntity.push(child);
        continue;
      }
      const key = entityTypeKey(child)!;
      let list = byType.get(key);
      if (!list) {
        list = [];
        byType.set(key, list);
      }
      list.push(child);
    }
    const afterUnion: QueryPlanBuildNode[] = [...nonEntity];
    for (const group of byType.values()) {
      const united = tryUnionEntityFetches(stitchingInfo, group, planCtx);
      if (united) {
        afterUnion.push(united);
      } else if (group.length === 1) {
        afterUnion.push(group[0]!);
      } else {
        // Union refused (requires / arg conflict) - still merge identical
        // selections across paths within this type when fully compatible
        // (object-identity subschema + entity + selection + gate).
        const byCompat = new Map<
          string,
          Array<Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>>
        >();
        for (const f of group) {
          const ck =
            fetchMergeCompatKey(f) ??
            `solo:${subschemaObjectId(f.subschema as object)}:${selectionSetKey(f.selectionSet)}`;
          let list = byCompat.get(ck);
          if (!list) {
            list = [];
            byCompat.set(ck, list);
          }
          list.push(f);
        }
        for (const compatGroup of byCompat.values()) {
          if (compatGroup.length > 1 && !pathsHaveNesting(compatGroup.flatMap(fetchFlattenPaths))) {
            afterUnion.push(mergeMultiPathFetches(compatGroup));
          } else {
            afterUnion.push(...compatGroup);
          }
        }
      }
    }
    const batchGroups = new Map<
      string,
      Array<Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>>
    >();
    const rest: QueryPlanBuildNode[] = [];
    const seenExact = new Set<string>();
    for (const child of afterUnion) {
      if (child.kind !== 'FetchNode') {
        rest.push(child);
        continue;
      }
      const exact = coalesceFetchKey(child);
      if (exact) {
        const exactFull = `${exact}::${selectionSetKey(child.selectionSet)}`;
        if (seenExact.has(exactFull)) {
          continue;
        }
        seenExact.add(exactFull);
      }
      const bKey = entityBatchKey(child);
      if (bKey) {
        let list = batchGroups.get(bKey);
        if (!list) {
          list = [];
          batchGroups.set(bKey, list);
        }
        list.push(child);
      } else {
        rest.push(child);
      }
    }
    for (const group of batchGroups.values()) {
      if (group.length === 1) {
        coalesced.push(group[0]!);
      } else if (pathsHaveNesting(group.flatMap(fetchFlattenPaths))) {
        coalesced.push(...group);
      } else {
        coalesced.push(mergeMultiPathFetches(group));
      }
    }
    coalesced.push(...rest);
  } else {
    const seenIslands = new Map<string, number>();
    for (const child of flat) {
      if (child.kind === 'IslandNode') {
        const ik = `${child.parentTypeName}.${child.fieldNode.name.value}::${islandFlattenPaths(
          child,
        )
          .map(p => p.join('\0'))
          .join('/')}::${child.fieldNode.alias?.value ?? ''}`;
        const existingIdx = seenIslands.get(ik);
        if (existingIdx != null) {
          // Same local field from overlapping fragments: merge selections
          // instead of dropping the later Island (would lose customer, etc.).
          const existing = coalesced[existingIdx] as Extract<
            QueryPlanBuildNode,
            { kind: 'IslandNode' }
          >;
          const mergedContinue =
            existing.continue && child.continue
              ? ({
                  kind: 'Parallel' as const,
                  nodes: [existing.continue, child.continue],
                } satisfies QueryPlanBuildNode)
              : (existing.continue ?? child.continue);
          coalesced[existingIdx] = {
            ...existing,
            // Stamp each occurrence's runIf onto nested selections (gated
            // inline fragments) before merge so `$a`→label / `$b`→details
            // keep their gates; Island runIf stays OR for the shared call.
            fieldNode: mergeFieldNodes(
              fieldNodeWithOccurrenceRunIfGates(existing),
              fieldNodeWithOccurrenceRunIfGates(child),
            ),
            // Dual @include fragments on the same field: keep either gate (OR).
            runIf: orRunIf(existing.runIf, child.runIf),
            continue: mergedContinue ? optimizeQueryPlanNode(mergedContinue, planCtx) : undefined,
          };
          continue;
        }
        seenIslands.set(ik, coalesced.length);
      }
      const prev = coalesced[coalesced.length - 1];
      if (child.kind === 'FetchNode' && prev?.kind === 'FetchNode') {
        const a = coalesceFetchKey(prev);
        const b = coalesceFetchKey(child);
        if (
          a &&
          b &&
          a === b &&
          selectionSetKey(prev.selectionSet) === selectionSetKey(child.selectionSet)
        ) {
          continue;
        }
        const united = tryUnionEntityFetches(stitchingInfo, [prev, child], planCtx);
        if (united) {
          coalesced[coalesced.length - 1] = united;
          continue;
        }
      }
      coalesced.push(child);
    }
    const pathCoalesced = coalesceSamePathEntityFields(
      { kind: 'Sequence', nodes: coalesced },
      planCtx,
    );
    const seqNodes = pathCoalesced.kind === 'Sequence' ? pathCoalesced.nodes : [pathCoalesced];
    const withinBatched = tryBatchWithinSequence(seqNodes, stitchingInfo);
    if (withinBatched) {
      return optimizeQueryPlanNode({ kind: 'Sequence', nodes: withinBatched }, planCtx);
    }
    if (seqNodes.length === 1) {
      return seqNodes[0]!;
    }
    return { kind: 'Sequence', nodes: seqNodes };
  }

  if (coalesced.length === 1) {
    return coalesced[0]!;
  }

  if (kind === 'Parallel') {
    const crossBatched = tryCrossBatchSequences(coalesced, stitchingInfo);
    if (crossBatched) {
      return optimizeQueryPlanNode(crossBatched, planCtx);
    }
  }

  return { kind, nodes: coalesced };
}
