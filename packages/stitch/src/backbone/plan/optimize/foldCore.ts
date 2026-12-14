import type { StitchingInfo } from '@graphql-tools/delegate';
import { getDefinedRootType } from '@graphql-tools/utils';
import {
  buildContextArgumentsForFetch,
  selectionHasContextArguments,
} from '../../contextArguments.js';
import { getBatchedMergeEntry, inferMergeArgName } from '../../mergeEntry.js';
import { collectExecutableNodes } from '../../planDependencies.js';
import type { QueryPlanBuildNode } from '../../types.js';
import { AGGRESSIVE_WAVE_FOLD_MIN_ENTITY_HOPS } from '../constants.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import {
  entityTypeIsSelfRecursive,
  selectionHasSkipInclude,
  selectionIsLeafOnly,
  selectionSafeForNestedPathMerge,
} from './batchShape.js';
import { fetchDependsOn } from './dependsOnCore.js';
import { entityBatchKey, entityTypeKey } from './fetchKeys.js';
import {
  buildCompletesWaveMap,
  countFoldableEntityNodes,
  earliestNodeWave,
  foldGroupWouldCreateDependsOnCycle,
  isEntityFetchNode,
  isFoldableEntityNode,
  makeSubschemaKeyFn,
  nodeCompletesIdList,
} from './foldHelpers.js';
import type { EntityFetchNode, ExecutableNode, FoldableEntityNode } from './nodeTypes.js';
import { collapseSameSubschemaEntityFetches } from './peelCore.js';
import { completesIdsForBatchAlias } from './peelMore.js';

export function expandFoldableToEntityFetches(node: FoldableEntityNode): EntityFetchNode[] {
  if (node.kind === 'FetchNode') {
    return [node];
  }
  // Prefer each alias's own completesIds so a re-fold after same-type
  // multi-path coalesce does not drop extra IDs via positional mapping.
  return node.aliases.map((a, i) => {
    const ids = completesIdsForBatchAlias(node, i);
    return {
      kind: 'FetchNode' as const,
      ...(ids.length ? { id: ids[0], completesIds: ids } : {}),
      ...(node.dependsOn?.length ? { dependsOn: node.dependsOn } : {}),
      subschema: node.subschema,
      entityTypeName: a.entityTypeName,
      selectionSet: a.selectionSet,
      flattenPaths: a.flattenPaths,
      runIf: a.runIf,
      ...(a.contextArguments?.length ? { contextArguments: a.contextArguments } : {}),
    };
  });
}

/**
 * Split contextual BatchFetch aliases into standalone Fetch nodes and attach
 * `@context` argument templates onto nodes that need them.
 */
export function attachContextArgumentsToPlan(
  node: QueryPlanBuildNode,
  planCtx: PlanCtx,
): QueryPlanBuildNode {
  const operation = planCtx.operation;
  const reservedVariableNames = new Set(
    (operation.variableDefinitions ?? []).map(d => d.variable.name.value),
  );
  const attachCtx = {
    operation,
    rootType: getDefinedRootType(planCtx.schema, operation.operation),
    fragments: planCtx.fragments,
    reservedVariableNames,
  };
  return attachContextArgumentsToPlanRec(node, planCtx, { n: 0 }, attachCtx);
}

function attachContextArgumentsToPlanRec(
  node: QueryPlanBuildNode,
  planCtx: PlanCtx,
  variableCounter: { n: number },
  attachCtx: {
    operation: typeof planCtx.operation;
    rootType: ReturnType<typeof getDefinedRootType>;
    fragments: typeof planCtx.fragments;
    reservedVariableNames: Set<string>;
  },
): QueryPlanBuildNode {
  const schema = planCtx.schema;
  const stitchingInfo = planCtx.stitchingInfo;
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    return {
      kind: node.kind,
      nodes: node.nodes.map(n =>
        attachContextArgumentsToPlanRec(n, planCtx, variableCounter, attachCtx),
      ),
    };
  }
  if (node.kind === 'ConditionNode') {
    return {
      ...node,
      ifClause: node.ifClause
        ? attachContextArgumentsToPlanRec(node.ifClause, planCtx, variableCounter, attachCtx)
        : undefined,
      elseClause: node.elseClause
        ? attachContextArgumentsToPlanRec(node.elseClause, planCtx, variableCounter, attachCtx)
        : undefined,
    };
  }
  if (
    node.kind === 'IslandNode' ||
    node.kind === 'SubscriptionNode' ||
    (node.kind === 'FetchNode' && node.continue)
  ) {
    return node.continue
      ? {
          ...node,
          continue: attachContextArgumentsToPlanRec(
            node.continue,
            planCtx,
            variableCounter,
            attachCtx,
          ),
        }
      : node;
  }
  if (node.kind === 'BatchFetchNode') {
    if (node.resolveToBatch) {
      return node.continue
        ? {
            ...node,
            continue: attachContextArgumentsToPlanRec(
              node.continue,
              planCtx,
              variableCounter,
              attachCtx,
            ),
          }
        : node;
    }
    // Contextual aliases must not share the raw BatchFetch document (no arg
    // injection). Expand them to Fetch nodes that carry contextArguments.
    // Use per-alias completesIds when present (same-type coalesce into batch).
    const ordinary: typeof node.aliases = [];
    const ordinaryIds: string[] = [];
    const contextual: QueryPlanBuildNode[] = [];
    for (let i = 0; i < node.aliases.length; i++) {
      const alias = node.aliases[i]!;
      const aliasCompletes = completesIdsForBatchAlias(node, i);
      if (
        !selectionHasContextArguments(
          stitchingInfo,
          node.subschema,
          alias.entityTypeName,
          alias.selectionSet,
        )
      ) {
        ordinary.push(alias);
        ordinaryIds.push(...aliasCompletes);
        continue;
      }
      const path = alias.flattenPaths[0] ?? [];
      const contextArguments = buildContextArgumentsForFetch(
        schema,
        stitchingInfo,
        node.subschema,
        alias.entityTypeName,
        alias.selectionSet,
        path,
        variableCounter,
        attachCtx,
      );
      contextual.push({
        kind: 'FetchNode',
        id: aliasCompletes[0] ?? node.id,
        completesIds: aliasCompletes.length
          ? aliasCompletes
          : (node.completesIds ?? (node.id ? [node.id] : undefined)),
        dependsOn: node.dependsOn,
        subschema: node.subschema,
        entityTypeName: alias.entityTypeName,
        selectionSet: alias.selectionSet,
        flattenPaths: alias.flattenPaths,
        runIf: alias.runIf,
        ...(contextArguments ? { contextArguments } : {}),
      });
    }
    if (!contextual.length) {
      return node;
    }
    if (!ordinary.length) {
      return contextual.length === 1 ? contextual[0]! : { kind: 'Parallel', nodes: contextual };
    }
    const batchRest: QueryPlanBuildNode = {
      ...node,
      aliases: ordinary,
      id: ordinaryIds[0] ?? node.id,
      completesIds: ordinaryIds.length ? [...new Set(ordinaryIds)] : undefined,
    };
    return { kind: 'Parallel', nodes: [batchRest, ...contextual] };
  }
  if (node.kind === 'FetchNode') {
    if (
      !node.entityTypeName ||
      !node.flattenPaths?.length ||
      !selectionHasContextArguments(
        stitchingInfo,
        node.subschema,
        node.entityTypeName,
        node.selectionSet,
      )
    ) {
      return node;
    }
    // Representative parentDepth from flattenPaths[0]; execute resolves the
    // nearest provider per entity via providerTypeNames (multi-path safe).
    const path = node.flattenPaths[0]!;
    const contextArguments = buildContextArgumentsForFetch(
      schema,
      stitchingInfo,
      node.subschema,
      node.entityTypeName,
      node.selectionSet,
      path,
      variableCounter,
      attachCtx,
    );
    return contextArguments ? { ...node, contextArguments } : node;
  }
  return node;
}

/**
 * Attach dependencies metadata from a fold group onto the collapsed node so
 * dependents still see every original completesId.
 */
export function withFoldDependencyMeta(
  collapsed: QueryPlanBuildNode,
  group: FoldableEntityNode[],
): QueryPlanBuildNode {
  const completesIds = [...new Set(group.flatMap(nodeCompletesIdList))];
  const dependsOn = new Set<string>();
  for (const h of group) {
    for (const d of h.dependsOn ?? []) {
      dependsOn.add(d);
    }
  }
  for (const id of completesIds) {
    dependsOn.delete(id);
  }
  const depList = [...dependsOn];
  if (collapsed.kind === 'FetchNode') {
    return {
      ...collapsed,
      id: completesIds[0] ?? collapsed.id,
      completesIds: completesIds.length ? completesIds : collapsed.completesIds,
      dependsOn: depList.length ? depList : collapsed.dependsOn,
    };
  }
  if (collapsed.kind === 'BatchFetchNode') {
    return {
      ...collapsed,
      id: completesIds[0] ?? collapsed.id,
      completesIds: completesIds.length ? completesIds : collapsed.completesIds,
      dependsOn: depList.length ? depList : collapsed.dependsOn,
    };
  }
  if (collapsed.kind === 'Parallel') {
    // Late fold may return Parallel(ordinary BatchFetch, contextual Fetches).
    // Each child must keep its own completion IDs: never assign the full group
    // union to the first child when siblings already own distinct IDs.
    return {
      kind: 'Parallel',
      nodes: collapsed.nodes.map((child, i) => {
        if (child.kind !== 'FetchNode' && child.kind !== 'BatchFetchNode') {
          return child;
        }
        const ownCompletes = nodeCompletesIdList(child);
        const childCompletes = ownCompletes.length
          ? ownCompletes
          : collapsed.nodes.length === 1 && completesIds.length
            ? completesIds
            : undefined;
        return {
          ...child,
          id:
            child.id ??
            ownCompletes[0] ??
            (collapsed.nodes.length === 1 ? completesIds[0] : undefined),
          completesIds: childCompletes?.length ? childCompletes : child.completesIds,
          dependsOn: i === 0 && depList.length ? depList : child.dependsOn,
        };
      }),
    };
  }
  return collapsed;
}

/**
 * Inside each Parallel, collapse same-subschema entity Fetches:
 * - same type -> multi-path / selection union when safe
 * - overlapping abstract/concrete (Product||Book) -> covering Fetch when
 *   possibles nest; else BatchFetch (including same root)
 * - disjoint concretes (Book||Magazine) -> BatchFetch
 */
export function groupParallelBatchFetches(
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
          continue: groupParallelBatchFetches(node.continue, planCtx),
        }
      : node;
  }
  if (node.kind === 'ConditionNode') {
    return {
      ...node,
      ifClause: node.ifClause ? groupParallelBatchFetches(node.ifClause, planCtx) : undefined,
      elseClause: node.elseClause ? groupParallelBatchFetches(node.elseClause, planCtx) : undefined,
    };
  }
  if (node.kind === 'Sequence') {
    const mapped = node.nodes.map(c => groupParallelBatchFetches(c, planCtx));
    // Consecutive independent entity Fetches can BatchFetch. Stop the run when
    // a node depends on an earlier node in the run (requires-with-argument:
    // D.comments → C.authorId → D.author must stay sequenced).
    const out: QueryPlanBuildNode[] = [];
    let i = 0;
    while (i < mapped.length) {
      if (!isEntityFetchNode(mapped[i]!)) {
        out.push(mapped[i]!);
        i++;
        continue;
      }
      const run: EntityFetchNode[] = [];
      while (i < mapped.length) {
        const node = mapped[i]!;
        if (!isEntityFetchNode(node)) {
          break;
        }
        const blocked = run.some(
          earlier =>
            fetchDependsOn(stitchingInfo, node, earlier, undefined, planCtx) ||
            fetchDependsOn(stitchingInfo, earlier, node, undefined, planCtx),
        );
        if (blocked) {
          break;
        }
        run.push(node);
        i++;
      }
      if (run.length < 2) {
        out.push(...run);
      } else {
        out.push(groupParallelBatchFetches({ kind: 'Parallel', nodes: run }, planCtx));
      }
    }
    return out.length === 1 ? out[0]! : { kind: 'Sequence', nodes: out };
  }
  if (node.kind !== 'Parallel') {
    return node;
  }
  const children = node.nodes.map(c => groupParallelBatchFetches(c, planCtx));
  const entityFetches = children.filter(isEntityFetchNode);
  if (entityFetches.length < 2) {
    return { kind: 'Parallel', nodes: children };
  }

  const subKey = makeSubschemaKeyFn();
  const bySub = new Map<string, EntityFetchNode[]>();
  for (const f of entityFetches) {
    const key = subKey(f.subschema);
    let list = bySub.get(key);
    if (!list) {
      list = [];
      bySub.set(key, list);
    }
    list.push(f);
  }

  const consumed = new Set<QueryPlanBuildNode>();
  const next: QueryPlanBuildNode[] = [];

  for (const child of children) {
    if (consumed.has(child)) {
      continue;
    }
    if (!isEntityFetchNode(child)) {
      next.push(child);
      continue;
    }
    const group = bySub.get(subKey(child.subschema));
    if (!group || group.length < 2) {
      next.push(child);
      continue;
    }
    if (group[0] !== child) {
      // Emitted when we visited group[0].
      continue;
    }
    for (const g of group) {
      consumed.add(g);
    }
    next.push(collapseSameSubschemaEntityFetches(stitchingInfo, group));
  }
  return next.length === 1 ? next[0]! : { kind: 'Parallel', nodes: next };
}

/** True when every entity type in the group shares one merge field + arg. */
export function groupCanTrueBatchHttp(group: FoldableEntityNode[]): boolean {
  const expanded = group.flatMap(expandFoldableToEntityFetches);
  if (!expanded.length) {
    return false;
  }
  const entries = expanded.map(f => getBatchedMergeEntry(f.subschema, f.entityTypeName));
  const first = entries[0];
  if (first == null) {
    return false;
  }
  const argName = inferMergeArgName(first.argsFromKeys);
  if (argName == null) {
    return false;
  }
  return entries.every(
    e =>
      e != null && e.fieldName === first.fieldName && inferMergeArgName(e.argsFromKeys) === argName,
  );
}

/**
 * Fold foldable entity nodes using `groupKey`. When `requireTrueBatchHttp` is
 * set, skip groups that cannot share one merge-field HTTP (avoids waiting on
 * a unioned dependsOn only to fall back to parallel Fetches).
 */
export function foldEntityNodesByKey(
  root: QueryPlanBuildNode,
  stitchingInfo: StitchingInfo,
  groupKey: (node: FoldableEntityNode) => string,
  opts: { requireTrueBatchHttp?: boolean } = {},
): QueryPlanBuildNode {
  const allNodes: Array<
    | Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>
    | Extract<QueryPlanBuildNode, { kind: 'BatchFetchNode' }>
    | Extract<QueryPlanBuildNode, { kind: 'IslandNode' }>
  > = [];
  collectExecutableNodes(root, allNodes, {});
  const foldable = allNodes.filter(isFoldableEntityNode);
  if (foldable.length < 2) {
    return root;
  }

  const groups = new Map<string, FoldableEntityNode[]>();
  for (const node of foldable) {
    const key = groupKey(node);
    let list = groups.get(key);
    if (!list) {
      list = [];
      groups.set(key, list);
    }
    list.push(node);
  }

  // completesId → node for transitive wait walks outside a fold group.
  // Index every executable node so Island / root Fetch waits stay reachable.
  const nodeByCompletesId = new Map<string, ExecutableNode>();
  for (const node of allNodes) {
    for (const id of nodeCompletesIdList(node)) {
      nodeByCompletesId.set(id, node);
    }
  }

  const replacement = new Map<QueryPlanBuildNode, QueryPlanBuildNode>();
  const skip = new Set<QueryPlanBuildNode>();
  for (const group of groups.values()) {
    if (group.length < 2) {
      continue;
    }
    if (opts.requireTrueBatchHttp && !groupCanTrueBatchHttp(group)) {
      continue;
    }
    // Reject groups whose combined waits reach a group member through an
    // outside node — merging would create a cycle that stripDependsOnCycles
    // would later sever (missing inputs). Same spirit as groupParallelBatchFetches.
    if (foldGroupWouldCreateDependsOnCycle(group, nodeByCompletesId)) {
      continue;
    }
    const expanded = group.flatMap(expandFoldableToEntityFetches);
    const collapsed = withFoldDependencyMeta(
      collapseSameSubschemaEntityFetches(stitchingInfo, expanded),
      group,
    );
    if (collapsed === group[0] && group.length === 1) {
      continue;
    }
    replacement.set(group[0]!, collapsed);
    for (let i = 1; i < group.length; i++) {
      skip.add(group[i]!);
    }
  }
  if (!replacement.size) {
    return root;
  }

  const rewrite = (node: QueryPlanBuildNode): QueryPlanBuildNode | null => {
    if (skip.has(node)) {
      return null;
    }
    const rep = replacement.get(node);
    if (rep) {
      return rep;
    }
    if (
      node.kind === 'IslandNode' ||
      node.kind === 'SubscriptionNode' ||
      (node.kind === 'FetchNode' && node.continue) ||
      (node.kind === 'BatchFetchNode' && node.continue)
    ) {
      const cont = node.continue ? rewrite(node.continue) : undefined;
      return cont === node.continue ? node : { ...node, continue: cont ?? undefined };
    }
    if (node.kind === 'ConditionNode') {
      const ifClause = node.ifClause ? rewrite(node.ifClause) : undefined;
      const elseClause = node.elseClause ? rewrite(node.elseClause) : undefined;
      return {
        ...node,
        ifClause: ifClause ?? undefined,
        elseClause: elseClause ?? undefined,
      };
    }
    if (node.kind === 'Sequence' || node.kind === 'Parallel') {
      const nodes: QueryPlanBuildNode[] = [];
      let changed = false;
      for (const c of node.nodes) {
        const next = rewrite(c);
        if (next == null) {
          changed = true;
          continue;
        }
        if (next !== c) {
          changed = true;
        }
        nodes.push(next);
      }
      if (!changed) {
        return node;
      }
      if (nodes.length === 0) {
        return null;
      }
      if (nodes.length === 1) {
        return nodes[0]!;
      }
      return { kind: node.kind, nodes };
    }
    return node;
  };

  return rewrite(root) ?? root;
}

/**
 * True when every expanded entity Fetch in `node` is safe for cross-wave
 * same-subgraph densify (Pass 3). Self-recursive key-bearing types
 * (many-plans Node) and skip/include-gated selections stay split.
 *
 * Nested-path-heavy Product selections are allowed here: Pass 1/2 already
 * failed to merge them (different dependsOn/waves), and QP densifies the
 * same subgraph into one HTTP. Cycle refusal stays in foldEntityNodesByKey.
 */
function nodeEligibleForCrossWaveSubgraphSink(node: FoldableEntityNode, planCtx: PlanCtx): boolean {
  const schema = planCtx.schema;
  if (!schema) {
    return false;
  }
  const stitchingInfo = planCtx.stitchingInfo;
  for (const fetch of expandFoldableToEntityFetches(node)) {
    if (!fetch.entityTypeName) {
      return false;
    }
    // Self-recursive key-bearing types (many-plans Node) are unsafe only when
    // the selection navigates that recursion. Leaf-only Brand/Category media
    // fields must still densify with Product BatchFetches on the same subgraph
    // (planning-large MEDIA ×2 → QP's single media node).
    if (
      entityTypeIsSelfRecursive(fetch.entityTypeName, schema, stitchingInfo) &&
      !selectionIsLeafOnly(fetch.selectionSet)
    ) {
      return false;
    }
    if (selectionHasSkipInclude(fetch.selectionSet)) {
      return false;
    }
  }
  return true;
}

/**
 * After dependsOn + entity-reuse annotation:
 * 1. Always fold nodes that share the **exact same dependsOn** + subgraph
 *    (safe ready-set; no continuous-dispatch delay).
 * 2. When many entity nodes remain (planning-large), also fold by earliest
 *    ready **wave** + subgraph. Gated so small plans like federation-example
 *    keep exact-deps-only scheduling. Wave groups must be able to share one
 *    merge-field HTTP.
 * 3. Cross-wave same-subgraph densify for Fetch **and** BatchFetch. Delays
 *    early ready-sets to unioned dependsOn when
 *    every expanded selection is nested-path-safe and non-self-recursive.
 *    Still keeps leaf-only type-union / identical-selection Fetch sinks for
 *    nodes that are not subgraph-eligible. Skips self-recursive types
 *    (many-plans Node).
 */
export function foldSameWaveSubgraphFetches(
  root: QueryPlanBuildNode,
  planCtx: PlanCtx,
): QueryPlanBuildNode {
  const stitchingInfo = planCtx.stitchingInfo;
  const subKey = makeSubschemaKeyFn();
  const depsKey = (node: FoldableEntityNode): string =>
    [...(node.dependsOn ?? [])].sort().join('\0');

  // Pass 1: exact ready-set (never delays independent chains).
  const next = foldEntityNodesByKey(
    root,
    stitchingInfo,
    node => `${depsKey(node)}::${subKey(node.subschema)}`,
  );

  // Pass 2: aggressive wave fold on large plans. Skip when dependsOn is already
  // cyclic — waveOf parks cycle members at 0 and BatchFetch densifies SCCs;
  // stripDependsOnCycles then cuts path edges (many-plans nulls). planning-large
  // stays non-cyclic so it still gets earliest-wave coalesce.
  if (countFoldableEntityNodes(next) < AGGRESSIVE_WAVE_FOLD_MIN_ENTITY_HOPS) {
    return next;
  }
  const { waves: waveById, cyclic } = buildCompletesWaveMap(next);
  if (cyclic) {
    return next;
  }
  const waved = foldEntityNodesByKey(
    next,
    stitchingInfo,
    node => `${earliestNodeWave(node, waveById)}::${subKey(node.subschema)}`,
    { requireTrueBatchHttp: true },
  );

  // Pass 3: cross-wave sink for Fetch and BatchFetch.
  // - Same-subgraph densify when every expanded selection is nested-path-safe
  //   and non-self-recursive (closes Mesh−QP BatchFetch duplicate gap).
  // - Else Fetch-only: leaf-only type unions / identical entityBatchKey sinks.
  // foldEntityNodesByKey refuses groups whose unioned dependsOn would cycle
  // through an outside node (foldGroupWouldCreateDependsOnCycle).
  return foldEntityNodesByKey(
    waved,
    stitchingInfo,
    node => {
      if (nodeEligibleForCrossWaveSubgraphSink(node, planCtx)) {
        return `sinksub:${subKey(node.subschema)}`;
      }
      if (node.kind === 'FetchNode') {
        const tk = entityTypeKey(node);
        const schema = planCtx.schema;
        // Prefer type-union for leaf-only non-recursive entities so differing
        // field sets (Brand±country) still share one node. Do this before
        // entityBatchKey, which would isolate each selection into its own group.
        if (
          tk &&
          selectionIsLeafOnly(node.selectionSet) &&
          schema &&
          node.entityTypeName &&
          !entityTypeIsSelfRecursive(node.entityTypeName, schema, stitchingInfo) &&
          !selectionHasSkipInclude(node.selectionSet)
        ) {
          return `sinktypeleaf:${tk}`;
        }
        const bk = entityBatchKey(node);
        if (bk && selectionSafeForNestedPathMerge(node, stitchingInfo, planCtx)) {
          return `sink:${bk}`;
        }
      }
      return `keep:${depsKey(node)}::${subKey(node.subschema)}::${node.id ?? ''}`;
    },
    { requireTrueBatchHttp: true },
  );
}
