import type { StitchingInfo } from '@graphql-tools/delegate';
import { getDefinedRootType } from '@graphql-tools/utils';
import {
  buildContextArgumentsForFetch,
  selectionHasContextArguments,
} from '../../contextArguments.js';
import { getBatchedMergeEntry, inferMergeArgName } from '../../mergeEntry.js';
import { collectExecutableNodes } from '../../planDependencies.js';
import { runIfKey } from '../../runIf.js';
import type { PlanDraftNode } from '../../types.js';
import { AGGRESSIVE_WAVE_FOLD_MIN_ENTITY_HOPS } from '../constants.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { collapsedOverwritesAlias, overwritesAliasAtOtherPath } from './aliasClash.js';
import { awaitedFieldsIn } from './awaitedFields.js';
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
  mergedDependsOnList,
  nodeCompletesIdList,
  unionCompletesIdList,
} from './foldHelpers.js';
import type { EntityFetchNode, ExecutableNode, FoldableEntityNode } from './nodeTypes.js';
import { collapseSameSubschemaEntityFetches } from './peelCore.js';
import { completesIdsForBatchAlias } from './peelMore.js';

export function expandFoldableToEntityFetches(node: FoldableEntityNode): EntityFetchNode[] {
  if (node.kind === 'Fetch') {
    return [node];
  }
  // Prefer each alias's own completesIds so a re-fold after same-type
  // multi-path coalesce does not drop extra IDs via positional mapping.
  return node.aliases.map((a, i) => {
    const ids = completesIdsForBatchAlias(node, i);
    return {
      kind: 'Fetch' as const,
      ...(ids.length ? { id: ids[0], completesIds: ids as string[] } : {}),
      ...((a.dependsOn?.length ? a.dependsOn : node.dependsOn)?.length
        ? { dependsOn: a.dependsOn?.length ? a.dependsOn : node.dependsOn }
        : {}),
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
export function attachContextArgumentsToPlan(node: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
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
  node: PlanDraftNode,
  planCtx: PlanCtx,
  variableCounter: { n: number },
  attachCtx: {
    operation: typeof planCtx.operation;
    rootType: ReturnType<typeof getDefinedRootType>;
    fragments: typeof planCtx.fragments;
    reservedVariableNames: Set<string>;
  },
): PlanDraftNode {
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
  if (node.kind === 'Condition') {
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
    node.kind === 'Island' ||
    node.kind === 'Subscription' ||
    (node.kind === 'Fetch' && node.continue)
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
  if (node.kind === 'BatchFetch') {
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
    const contextual: PlanDraftNode[] = [];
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
        kind: 'Fetch',
        id: aliasCompletes[0] ?? node.id,
        completesIds: aliasCompletes.length
          ? (aliasCompletes as string[])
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
    const batchRest: PlanDraftNode = {
      ...node,
      aliases: ordinary,
      id: ordinaryIds[0] ?? node.id,
      completesIds: ordinaryIds.length ? [...new Set(ordinaryIds)] : undefined,
    };
    return { kind: 'Parallel', nodes: [batchRest, ...contextual] };
  }
  if (node.kind === 'Fetch') {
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
  collapsed: PlanDraftNode,
  group: FoldableEntityNode[],
): PlanDraftNode {
  const completesIds = unionCompletesIdList(group);
  const dependsOn = mergedDependsOnList(group, completesIds);
  if (collapsed.kind === 'Fetch') {
    return {
      ...collapsed,
      id: completesIds[0] ?? collapsed.id,
      completesIds: completesIds.length ? (completesIds as string[]) : collapsed.completesIds,
      dependsOn: dependsOn ?? collapsed.dependsOn,
    };
  }
  if (collapsed.kind === 'BatchFetch') {
    return {
      ...collapsed,
      id: completesIds[0] ?? collapsed.id,
      completesIds: completesIds.length ? (completesIds as string[]) : collapsed.completesIds,
      dependsOn: dependsOn ?? collapsed.dependsOn,
    };
  }
  if (collapsed.kind === 'Parallel') {
    // Late fold may return Parallel(ordinary BatchFetch, contextual Fetches).
    // Each child must keep its own completion IDs: never assign the full group
    // union to the first child when siblings already own distinct IDs.
    return {
      kind: 'Parallel',
      nodes: collapsed.nodes.map((child, i) => {
        if (child.kind !== 'Fetch' && child.kind !== 'BatchFetch') {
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
          completesIds: childCompletes?.length ? (childCompletes as string[]) : child.completesIds,
          dependsOn: i === 0 && dependsOn != null ? dependsOn : child.dependsOn,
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
export function groupParallelBatchFetches(node: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  const stitchingInfo = planCtx.stitchingInfo;
  if (
    node.kind === 'Island' ||
    node.kind === 'Subscription' ||
    ((node.kind === 'Fetch' || node.kind === 'BatchFetch') && node.continue)
  ) {
    return node.continue
      ? {
          ...node,
          continue: groupParallelBatchFetches(node.continue, planCtx),
        }
      : node;
  }
  if (node.kind === 'Condition') {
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
    const out: PlanDraftNode[] = [];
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

  const consumed = new Set<PlanDraftNode>();
  const next: PlanDraftNode[] = [];

  for (const child of children) {
    if (consumed.has(child)) {
      continue;
    }
    if (!isEntityFetchNode(child)) {
      next.push(child);
      continue;
    }
    const group = bySub.get(subKey(child.subschema));
    if (!group || group.length < 2 || overwritesAliasAtOtherPath(group, planCtx, true)) {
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
  root: PlanDraftNode,
  planCtx: PlanCtx,
  groupKey: (node: FoldableEntityNode) => string,
  opts: { requireTrueBatchHttp?: boolean; beforeSink?: boolean; onlyFewerRequests?: boolean } = {},
): PlanDraftNode {
  const allNodes: Array<
    | Extract<PlanDraftNode, { kind: 'Fetch' }>
    | Extract<PlanDraftNode, { kind: 'BatchFetch' }>
    | Extract<PlanDraftNode, { kind: 'Island' }>
  > = [];
  collectExecutableNodes(root, allNodes, {});
  const foldable = allNodes.filter(isFoldableEntityNode);
  if (foldable.length < 2 && (opts.beforeSink || !foldable.some(hasSplitAliasesOfOneType))) {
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

  // Only nodes that wait for the same nodes get joined across paths with different gates.
  const awaited = awaitedFieldsIn(root, planCtx);
  const replacement = new Map<PlanDraftNode, PlanDraftNode>();
  const skip = new Set<PlanDraftNode>();
  for (const group of groups.values()) {
    const alone = group.length < 2;
    if (alone && (opts.beforeSink || !hasSplitAliasesOfOneType(group[0]!))) {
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
    // `foldAfterSink` looks at such groups again and only counts the same type.
    if (opts.beforeSink && overwritesAliasAtOtherPath(expanded, planCtx, true)) {
      continue;
    }
    const collapsed = withFoldDependencyMeta(
      collapseSameSubschemaEntityFetches(
        planCtx.stitchingInfo,
        expanded,
        opts.beforeSink ? undefined : planCtx,
        opts.beforeSink ? undefined : awaited,
      ),
      group,
    );
    if (!opts.beforeSink && collapsedOverwritesAlias(collapsed, planCtx)) {
      continue;
    }
    if (
      opts.onlyFewerRequests &&
      !alone &&
      requestCount(collapsed) >= group.reduce((sum, node) => sum + requestCount(node), 0)
    ) {
      continue;
    }
    if (collapsed === group[0] && group.length === 1) {
      continue;
    }
    if (alone && collapsed.kind === 'BatchFetch' && collapsed.aliases.length >= expanded.length) {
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

  const rewrite = (node: PlanDraftNode): PlanDraftNode | null => {
    if (skip.has(node)) {
      return null;
    }
    const rep = replacement.get(node);
    if (rep) {
      return rep;
    }
    if (
      node.kind === 'Island' ||
      node.kind === 'Subscription' ||
      (node.kind === 'Fetch' && node.continue) ||
      (node.kind === 'BatchFetch' && node.continue)
    ) {
      const cont = node.continue ? rewrite(node.continue) : undefined;
      return cont === node.continue ? node : { ...node, continue: cont ?? undefined };
    }
    if (node.kind === 'Condition') {
      const ifClause = node.ifClause ? rewrite(node.ifClause) : undefined;
      const elseClause = node.elseClause ? rewrite(node.elseClause) : undefined;
      return {
        ...node,
        ifClause: ifClause ?? undefined,
        elseClause: elseClause ?? undefined,
      };
    }
    if (node.kind === 'Sequence' || node.kind === 'Parallel') {
      const nodes: PlanDraftNode[] = [];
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

/** A BatchFetch planned before its waits were known can still have such aliases apart. */
function hasSplitAliasesOfOneType(node: FoldableEntityNode): boolean {
  if (node.kind !== 'BatchFetch' || node.resolveToBatch || node.continue) {
    return false;
  }
  return node.aliases.some((alias, i) =>
    node.aliases.some(
      (other, j) =>
        j > i &&
        other.entityTypeName === alias.entityTypeName &&
        (runIfKey(other.runIf) !== runIfKey(alias.runIf) ||
          selectionHasSkipInclude(alias.selectionSet) ||
          selectionHasSkipInclude(other.selectionSet)),
    ),
  );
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
 * Key for what a node really waits for. Two ids of one node are the same wait, and a node
 * that another awaited node waits for itself adds nothing.
 */
function makeWaitKeyFn(root: PlanDraftNode): (node: FoldableEntityNode) => string {
  const nodes: ExecutableNode[] = [];
  collectExecutableNodes(root, nodes, {});
  const byId = new Map<string, ExecutableNode>();
  const index = new Map<ExecutableNode, number>();
  nodes.forEach((node, i) => {
    index.set(node, i);
    for (const id of nodeCompletesIdList(node)) {
      byId.set(id, node);
    }
  });
  const waitsOf = new Map<ExecutableNode, ExecutableNode[]>();
  const awaited = (node: ExecutableNode) => {
    let waits = waitsOf.get(node);
    if (!waits) {
      waits = [...new Set(node.dependsOn?.flatMap(id => byId.get(id) ?? []))];
      waitsOf.set(node, waits);
    }
    return waits;
  };
  const awaitedBefore = (node: ExecutableNode, seen: Set<ExecutableNode>) => {
    for (const dep of awaited(node)) {
      if (!seen.has(dep)) {
        seen.add(dep);
        awaitedBefore(dep, seen);
      }
    }
    return seen;
  };
  return node => {
    const waits = awaited(node);
    const earlier = new Set<ExecutableNode>();
    for (const wait of waits) {
      awaitedBefore(wait, earlier);
    }
    return waits
      .filter(wait => !earlier.has(wait))
      .map(wait => index.get(wait))
      .sort()
      .join(',');
  };
}

/**
 * After dependsOn + entity-reuse annotation:
 * 1. Always fold nodes that share the **exact same dependsOn** + subgraph
 *    (safe ready-set; no continuous-dispatch delay).
 *    On small plans also when the ids differ but both really wait for the same nodes.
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
export function foldSameWaveSubgraphFetches(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  const stitchingInfo = planCtx.stitchingInfo;
  const subKey = makeSubschemaKeyFn();
  const depsKey = (node: FoldableEntityNode): string => {
    const deps = node.dependsOn;
    if (deps == null || deps.length === 0) {
      return '';
    }
    if (deps.length === 1) {
      return deps[0]!;
    }
    return [...deps].sort().join('\0');
  };

  // Pass 1: exact ready-set (never delays independent chains).
  // On large plans, the joins that need the waits of each fetch run in `foldAfterSink`.
  const large = countFoldableEntityNodes(root) >= AGGRESSIVE_WAVE_FOLD_MIN_ENTITY_HOPS;
  const next = foldEntityNodesByKey(
    root,
    planCtx,
    node => `${depsKey(node)}::${subKey(node.subschema)}`,
    { beforeSink: large },
  );

  // Pass 2: aggressive wave fold on large plans. Skip when dependsOn is already
  // cyclic — waveOf parks cycle members at 0 and BatchFetch densifies SCCs;
  // stripDependsOnCycles then cuts path edges (many-plans nulls). planning-large
  // stays non-cyclic so it still gets earliest-wave coalesce.
  if (countFoldableEntityNodes(next) < AGGRESSIVE_WAVE_FOLD_MIN_ENTITY_HOPS) {
    const waitKey = makeWaitKeyFn(next);
    return joinAliasesInBatches(
      foldEntityNodesByKey(next, planCtx, node => `${waitKey(node)}::${subKey(node.subschema)}`),
      planCtx,
    );
  }
  const { waves: waveById, cyclic } = buildCompletesWaveMap(next);
  if (cyclic) {
    return next;
  }
  const waved = foldEntityNodesByKey(
    next,
    planCtx,
    node => `${earliestNodeWave(node, waveById)}::${subKey(node.subschema)}`,
    { requireTrueBatchHttp: true, beforeSink: true },
  );

  // Pass 3: cross-wave sink for Fetch and BatchFetch.
  // - Same-subgraph densify when every expanded selection is nested-path-safe
  //   and non-self-recursive (closes Mesh−QP BatchFetch duplicate gap).
  // - Else Fetch-only: leaf-only type unions / identical entityBatchKey sinks.
  // foldEntityNodesByKey refuses groups whose unioned dependsOn would cycle
  // through an outside node (foldGroupWouldCreateDependsOnCycle).
  return foldEntityNodesByKey(
    waved,
    planCtx,
    node => {
      if (nodeEligibleForCrossWaveSubgraphSink(node, planCtx)) {
        return `sinksub:${subKey(node.subschema)}`;
      }
      if (node.kind === 'Fetch') {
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
    { requireTrueBatchHttp: true, beforeSink: true },
  );
}

/**
 * On large plans, joins fetches that wait for the same nodes after the folds that can delay
 * a fetch. Doing it earlier would let those folds delay more fetches.
 */
export function foldAfterSink(
  before: PlanDraftNode,
  root: PlanDraftNode,
  planCtx: PlanCtx,
): PlanDraftNode {
  if (countFoldableEntityNodes(before) < AGGRESSIVE_WAVE_FOLD_MIN_ENTITY_HOPS) {
    return root;
  }
  const subKey = makeSubschemaKeyFn();
  const waitKey = makeWaitKeyFn(root);
  const nodes: ExecutableNode[] = [];
  collectExecutableNodes(root, nodes, {});
  const perSubschema = new Map<string, number>();
  for (const node of nodes) {
    if (isFoldableEntityNode(node)) {
      const key = subKey(node.subschema);
      perSubschema.set(key, (perSubschema.get(key) ?? 0) + 1);
    }
  }
  return joinAliasesInBatches(
    foldEntityNodesByKey(
      root,
      planCtx,
      node => {
        const sub = subKey(node.subschema);
        return perSubschema.get(sub)! > 1 ? `${waitKey(node)}::${sub}` : sub;
      },
      { onlyFewerRequests: true },
    ),
    planCtx,
  );
}

function requestCount(node: PlanDraftNode): number {
  if (node.kind === 'BatchFetch') {
    const { aliases } = node;
    const oneRequest =
      aliases.some(alias => alias.entityTypeName !== aliases[0]!.entityTypeName) ||
      aliases.every(alias => selectionIsLeafOnly(alias.selectionSet));
    return oneRequest ? 1 : aliases.length;
  }
  if (node.kind === 'Parallel') {
    return node.nodes.reduce((sum, child) => sum + requestCount(child), 0);
  }
  return 1;
}

/** Joins aliases of one type inside each BatchFetch. Their waits are already shared. */
function joinAliasesInBatches(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  const nodes: ExecutableNode[] = [];
  collectExecutableNodes(root, nodes, {});
  if (!nodes.some(node => isFoldableEntityNode(node) && hasSplitAliasesOfOneType(node))) {
    return root;
  }
  let seq = 0;
  return foldEntityNodesByKey(root, planCtx, () => `${seq++}`);
}
