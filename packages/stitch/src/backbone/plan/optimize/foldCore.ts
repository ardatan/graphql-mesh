import { isObjectType, Kind, type FieldNode, type SelectionSetNode } from 'graphql';
import type { StitchingInfo } from '@graphql-tools/delegate';
import { getDefinedRootType, memoize1 } from '@graphql-tools/utils';
import {
  buildContextArgumentsForFetch,
  selectionHasContextArguments,
} from '../../contextArguments.js';
import { getBatchedMergeEntry, inferMergeArgName } from '../../mergeEntry.js';
import { collectExecutableNodes } from '../../planDependencies.js';
import { isNeverRunIf, runIfKey } from '../../runIf.js';
import type { PathSegment, PlanDraftNode } from '../../types.js';
import { AGGRESSIVE_WAVE_FOLD_MIN_ENTITY_HOPS } from '../constants.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import {
  entityTypeIsSelfRecursive,
  selectionHasSkipInclude,
  selectionIsLeafOnly,
  selectionSafeForNestedPathMerge,
} from './batchShape.js';
import { fetchDependsOn, tryUnionEntityFetches, waitsAmong } from './dependsOnCore.js';
import { entityBatchKey, entityTypeKey } from './fetchKeys.js';
import { forEachExecutableFetchOccurrence } from './fetchWalk.js';
import {
  batchAliasFromEntityNode,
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
import { writesObjectAt } from './pathUse.js';
import { collapseSameSubschemaEntityFetches } from './peelCore.js';
import { completesIdsForBatchAlias, mergeMultiPathFetches } from './peelMore.js';
import { responseKeyOf, rootFieldsOf } from './rootCoverage.js';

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

function collectFetches(root: PlanDraftNode): EntityFetchNode[] {
  const fetches: EntityFetchNode[] = [];
  forEachExecutableFetchOccurrence(root, occurrence => {
    fetches.push(
      (occurrence.kind === 'Fetch' ? occurrence.node : occurrence.synthetic) as EntityFetchNode,
    );
  });
  return fetches;
}

/**
 * Inside each Parallel, collapse same-subschema entity Fetches:
 * - same type -> multi-path / selection union when safe
 * - overlapping abstract/concrete (Product||Book) -> covering Fetch when
 *   possibles nest; else BatchFetch (including same root)
 * - disjoint concretes (Book||Magazine) -> BatchFetch
 */
export function groupParallelBatchFetches(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  let waits: ReturnType<typeof waitsAmong> | undefined;
  const waitsFor = (fetch: EntityFetchNode) =>
    (waits ??= waitsAmong(collectFetches(root), planCtx))(fetch);
  return groupParallelFetches(root, planCtx, waitsFor);
}

function groupParallelFetches(
  node: PlanDraftNode,
  planCtx: PlanCtx,
  waitsFor: (fetch: EntityFetchNode) => ReadonlySet<PlanDraftNode>,
): PlanDraftNode {
  const stitchingInfo = planCtx.stitchingInfo;
  if (
    node.kind === 'Island' ||
    node.kind === 'Subscription' ||
    ((node.kind === 'Fetch' || node.kind === 'BatchFetch') && node.continue)
  ) {
    return node.continue
      ? {
          ...node,
          continue: groupParallelFetches(node.continue, planCtx, waitsFor),
        }
      : node;
  }
  if (node.kind === 'Condition') {
    return {
      ...node,
      ifClause: node.ifClause ? groupParallelFetches(node.ifClause, planCtx, waitsFor) : undefined,
      elseClause: node.elseClause
        ? groupParallelFetches(node.elseClause, planCtx, waitsFor)
        : undefined,
    };
  }
  if (node.kind === 'Sequence') {
    const mapped = node.nodes.map(c => groupParallelFetches(c, planCtx, waitsFor));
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
        out.push(groupParallelFetches({ kind: 'Parallel', nodes: run }, planCtx, waitsFor));
      }
    }
    return out.length === 1 ? out[0]! : { kind: 'Sequence', nodes: out };
  }
  if (node.kind !== 'Parallel') {
    return node;
  }
  const children = node.nodes.map(c => groupParallelFetches(c, planCtx, waitsFor));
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
    // A branch can wait for a fetch in another branch through a third one.
    const independent: EntityFetchNode[][] = [];
    for (const fetch of group) {
      const target = independent.find(members =>
        members.every(m => !waitsFor(m).has(fetch) && !waitsFor(fetch).has(m)),
      );
      if (target) {
        target.push(fetch);
      } else {
        independent.push([fetch]);
      }
    }
    for (const members of independent) {
      next.push(
        members.length > 1
          ? collapseSameSubschemaEntityFetches(stitchingInfo, members, planCtx)
          : members[0]!,
      );
    }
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
  opts: { requireTrueBatchHttp?: boolean } = {},
): PlanDraftNode {
  const allNodes: Array<
    | Extract<PlanDraftNode, { kind: 'Fetch' }>
    | Extract<PlanDraftNode, { kind: 'BatchFetch' }>
    | Extract<PlanDraftNode, { kind: 'Island' }>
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

  const replacement = new Map<PlanDraftNode, PlanDraftNode>();
  const skip = new Set<PlanDraftNode>();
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
      collapseSameSubschemaEntityFetches(planCtx.stitchingInfo, expanded, planCtx),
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
export function foldSameWaveSubgraphFetches(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  return foldReadyFetches(foldByWave(root, planCtx), planCtx);
}

type NodeGraph = {
  nodes: readonly ExecutableNode[];
  producersOf(node: ExecutableNode): ReadonlySet<ExecutableNode>;
  ancestorsOf(node: ExecutableNode): ReadonlySet<ExecutableNode>;
  /** Number of nodes that have to finish one after another before this one can start. */
  stepOf(node: ExecutableNode): number;
};

function readNodeGraph(root: PlanDraftNode): NodeGraph {
  const nodes: ExecutableNode[] = [];
  collectExecutableNodes(root, nodes, {});
  let byId: Map<string, ExecutableNode> | undefined;
  const producersOf = memoize1((node: ExecutableNode): ReadonlySet<ExecutableNode> => {
    if (!byId) {
      byId = new Map();
      for (const n of nodes) {
        for (const id of nodeCompletesIdList(n)) {
          byId.set(id, n);
        }
      }
    }
    const nodeById = byId;
    const producers = new Set<ExecutableNode>();
    for (const id of node.dependsOn ?? []) {
      const producer = nodeById.get(id);
      if (producer && producer !== node) {
        producers.add(producer);
      }
    }
    return producers;
  });
  const ancestorsOf = memoize1((node: ExecutableNode): ReadonlySet<ExecutableNode> => {
    // A set grows while it is iterated, so this also ends when nodes wait for each other.
    const ancestors = new Set(producersOf(node));
    for (const ancestor of ancestors) {
      for (const producer of producersOf(ancestor)) {
        ancestors.add(producer);
      }
    }
    return ancestors;
  });
  const steps = new Map<ExecutableNode, number>();
  const stepOf = (node: ExecutableNode): number => {
    let step = steps.get(node);
    if (step == null) {
      steps.set(node, 0);
      step = 0;
      for (const producer of producersOf(node)) {
        step = Math.max(step, stepOf(producer) + 1);
      }
      steps.set(node, step);
    }
    return step;
  };
  return { nodes, producersOf, ancestorsOf, stepOf };
}

/** Nodes that can join, by subgraph. Only subgraphs with more than one are kept. */
function joinableNodes(nodes: readonly ExecutableNode[]): FoldableEntityNode[][] {
  const bySubschema = new Map<FoldableEntityNode['subschema'], FoldableEntityNode[]>();
  for (const node of nodes) {
    if (!isFoldableEntityNode(node)) {
      continue;
    }
    const never =
      node.kind === 'Fetch'
        ? isNeverRunIf(node.runIf)
        : node.aliases.some(alias => isNeverRunIf(alias.runIf));
    if (never) {
      continue;
    }
    const list = bySubschema.get(node.subschema);
    if (list) {
      list.push(node);
    } else {
      bySubschema.set(node.subschema, [node]);
    }
  }
  const joinable: FoldableEntityNode[][] = [];
  for (const list of bySubschema.values()) {
    if (list.length > 1) {
      joinable.push(list);
    }
  }
  return joinable;
}

/**
 * Fold same-subgraph nodes that become ready at the same moment although their `dependsOn` lists
 * differ. That happens when the lists name different parts of one batch, or when one of them also
 * names a node that another entry waits for anyway.
 */
function foldSameReadyFetches(
  root: PlanDraftNode,
  planCtx: PlanCtx,
  { producersOf, ancestorsOf }: NodeGraph,
  joinable: FoldableEntityNode[][],
): PlanDraftNode {
  const keys = new Map<PlanDraftNode, string>();
  const seen = new Set<string>();
  let shared = false;
  for (const [key, nodes] of joinable.entries()) {
    for (const node of nodes) {
      const producers = [...producersOf(node)];
      const ids = producers
        .filter(producer => !producers.some(other => ancestorsOf(other).has(producer)))
        .map(producer => producer.id ?? '')
        .sort();
      const group = `${ids.join('\0')}::${key}`;
      shared ||= seen.has(group);
      seen.add(group);
      keys.set(node, group);
    }
  }
  if (!shared) {
    return root;
  }
  return foldEntityNodesByKey(root, planCtx, node => keys.get(node) ?? `keep:${node.id}`, {
    requireTrueBatchHttp: true,
  });
}

/**
 * Fold a node into a later one for the same subgraph when nothing needs it before that one is
 * done. The later node must wait for its producers anyway, so no other node starts later.
 */
function foldIntoLaterFetch(
  root: PlanDraftNode,
  planCtx: PlanCtx,
  { nodes, producersOf, ancestorsOf, stepOf }: NodeGraph,
  joinable: FoldableEntityNode[][],
): PlanDraftNode {
  const peersOf = new Map<ExecutableNode, FoldableEntityNode[]>();
  for (const peers of joinable) {
    for (const node of peers) {
      peersOf.set(node, peers);
    }
  }
  let dependentsOf: Map<ExecutableNode, ExecutableNode[]> | undefined;
  for (const early of nodes) {
    const peers = peersOf.get(early);
    if (!peers) {
      continue;
    }
    const step = stepOf(early);
    let later: FoldableEntityNode[] | undefined;
    for (const node of peers) {
      if (node !== early && stepOf(node) > step) {
        (later ??= []).push(node);
      }
    }
    if (!later) {
      continue;
    }
    if (!dependentsOf) {
      dependentsOf = new Map();
      for (const node of nodes) {
        for (const producer of producersOf(node)) {
          const list = dependentsOf.get(producer);
          if (list) {
            list.push(node);
          } else {
            dependentsOf.set(producer, [node]);
          }
        }
      }
    }
    const dependents = dependentsOf.get(early) ?? [];
    const producers = [...producersOf(early)];
    later = later
      .filter(
        node =>
          producers.every(producer => ancestorsOf(node).has(producer)) &&
          dependents.every(dependent => stepOf(dependent) > stepOf(node)),
      )
      .sort((a, b) => stepOf(a) - stepOf(b));
    for (const node of later) {
      if (!groupCanTrueBatchHttp([early as FoldableEntityNode, node])) {
        continue;
      }
      const next = foldEntityNodesByKey(
        root,
        planCtx,
        n => (n === early || n === node ? 'join' : `keep:${n.id}`),
        { requireTrueBatchHttp: true },
      );
      if (hasFewerNodes(next, root, nodes.length)) {
        return next;
      }
    }
  }
  return root;
}

/** Whether `node` selects on the objects at `path` all fields `fetch` asks for, and can return them. */
function returnsFieldsAt(
  node: ExecutableNode,
  path: readonly PathSegment[],
  { entityTypeName, selectionSet: { selections } }: EntityFetchNode,
  { stitchingInfo }: PlanCtx,
): boolean {
  if (node.kind === 'Island') {
    return false;
  }
  const { subschema } = node;
  const type = subschema.schema.getType(entityTypeName);
  const provided = Object.values(stitchingInfo.mergedTypes).flatMap(
    merged =>
      merged.providedSelectionsByField?.get(subschema)?.[String(path[path.length - 1])]
        ?.selections ?? [],
  );
  const returns = (field: FieldNode): boolean =>
    (isObjectType(type) && field.name.value in type.getFields()) ||
    provided.some(sel => sel.kind === Kind.FIELD && sel.name.value === field.name.value);
  const writes: { flattenPaths?: PathSegment[][]; selectionSet: SelectionSetNode }[] =
    node.kind === 'BatchFetch'
      ? node.aliases
      : node.rootField
        ? [
            {
              flattenPaths: [[]],
              selectionSet: { kind: Kind.SELECTION_SET, selections: rootFieldsOf(node) },
            },
          ]
        : [node];
  return selections.every(
    sel =>
      sel.kind === Kind.FIELD &&
      (sel.name.value === '__typename' ||
        (returns(sel) &&
          writes.some(({ flattenPaths, selectionSet }) =>
            flattenPaths?.some(
              base =>
                base.length < path.length &&
                writesObjectAt([...path, responseKeyOf(sel)], base, selectionSet),
            ),
          ))),
  );
}

type BatchFetchNode = Extract<PlanDraftNode, { kind: 'BatchFetch' }>;

function mayBeEqual(a: SelectionSetNode, b: SelectionSetNode): boolean {
  const { selections } = a;
  if (selections.length !== b.selections.length) {
    return false;
  }
  for (let i = 0; i < selections.length; i++) {
    const x = selections[i]!;
    const y = b.selections[i]!;
    if (
      x.kind !== y.kind ||
      (x.kind === Kind.FIELD && x.name.value !== (y as FieldNode).name.value)
    ) {
      return false;
    }
  }
  return true;
}

/** Joins the aliases of a batch that ask for the same leaf fields of the same type. */
function joinEqualAliases(batch: BatchFetchNode): PlanDraftNode {
  const { aliases } = batch;
  if (aliases.length < 2) {
    return batch;
  }
  // Equal aliases have the same type and the same fields.
  let possible = false;
  for (let i = 1; i < aliases.length && !possible; i++) {
    const a = aliases[i]!;
    for (let j = 0; j < i; j++) {
      const b = aliases[j]!;
      if (a.entityTypeName === b.entityTypeName && mayBeEqual(a.selectionSet, b.selectionSet)) {
        possible = true;
        break;
      }
    }
  }
  if (!possible) {
    return batch;
  }
  const groups = new Map<string, EntityFetchNode[]>();
  for (const fetch of expandFoldableToEntityFetches(batch)) {
    const key =
      (!fetch.contextArguments &&
        selectionIsLeafOnly(fetch.selectionSet) &&
        entityBatchKey(fetch)) ||
      `keep:${groups.size}`;
    const group = groups.get(key);
    if (group) {
      group.push(fetch);
    } else {
      groups.set(key, [fetch]);
    }
  }
  if (groups.size === aliases.length) {
    return batch;
  }
  const fetches = [...groups.values()].map(group =>
    group.length > 1 ? (mergeMultiPathFetches(group) as EntityFetchNode) : group[0]!,
  );
  return withFoldDependencyMeta(
    fetches.length === 1
      ? fetches[0]!
      : { ...batch, aliases: fetches.map(batchAliasFromEntityNode) },
    [batch],
  );
}

/**
 * A batch for one type sends a request for each alias when one of them selects nested objects.
 * Aliases that fit together share a request then, and their entities get a few more fields.
 */
function joinSameTypeAliases(
  batch: BatchFetchNode,
  nodes: readonly ExecutableNode[],
  planCtx: PlanCtx,
): PlanDraftNode {
  if (batch.resolveToBatch || batch.continue) {
    return batch;
  }
  const [first] = batch.aliases;
  // The other batches send one request, where only aliases with the same fields are worth joining.
  const sendsOneRequest =
    batch.aliases.some(alias => alias.entityTypeName !== first!.entityTypeName) ||
    batch.aliases.every(alias => selectionIsLeafOnly(alias.selectionSet));
  if (sendsOneRequest) {
    return joinEqualAliases(batch);
  }
  const joined: EntityFetchNode[] = [];
  // The entities can already have the fields, for example from `@provides`. Then there is no
  // request for them, which joining would undo.
  const mayHaveFields = memoize1((fetch: EntityFetchNode) =>
    (fetch.flattenPaths ?? []).every(path =>
      nodes.some(node => node !== batch && returnsFieldsAt(node, path, fetch, planCtx)),
    ),
  );
  const pathKeys = memoize1(
    (fetch: EntityFetchNode) => new Set((fetch.flattenPaths ?? []).map(path => path.join('\0'))),
  );
  /** Whether all entities `fetch` could send are in the request of `other` anyway. */
  const sentWith = (fetch: EntityFetchNode, other: EntityFetchNode) =>
    !mayHaveFields(other) && [...pathKeys(fetch)].every(key => pathKeys(other).has(key));
  const fetches = expandFoldableToEntityFetches(batch);
  const leafOnly = (fetch: EntityFetchNode) => selectionIsLeafOnly(fetch.selectionSet);
  // Leaf fields first: only those can also join when one path is below the other.
  for (const fetch of [...fetches.filter(leafOnly), ...fetches.filter(f => !leafOnly(f))]) {
    let united: PlanDraftNode | null = null;
    const index = joined.findIndex(other => {
      united =
        runIfKey(other.runIf) === runIfKey(fetch.runIf) &&
        (!mayHaveFields(other) || sentWith(other, fetch)) &&
        (!mayHaveFields(fetch) || sentWith(fetch, other))
          ? tryUnionEntityFetches(planCtx.stitchingInfo, [other, fetch], planCtx, {
              nestedPaths: leafOnly(other) && leafOnly(fetch),
            })
          : null;
      return united != null;
    });
    if (united) {
      joined[index] = united as EntityFetchNode;
    } else {
      joined.push(fetch);
    }
  }
  if (joined.length === batch.aliases.length) {
    return batch;
  }
  return withFoldDependencyMeta(
    joined.length === 1
      ? joined[0]!
      : { ...batch, aliases: joined.map((fetch, i) => batchAliasFromEntityNode(fetch, i)) },
    [batch],
  );
}

function mapBatchFetches(
  node: PlanDraftNode,
  map: (batch: BatchFetchNode) => PlanDraftNode,
): PlanDraftNode {
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    let nodes: PlanDraftNode[] | undefined;
    for (let i = 0; i < node.nodes.length; i++) {
      const child = node.nodes[i]!;
      const mapped = mapBatchFetches(child, map);
      if (mapped !== child) {
        nodes ??= node.nodes.slice();
        nodes[i] = mapped;
      }
    }
    return nodes ? { kind: node.kind, nodes } : node;
  }
  return node.kind === 'BatchFetch' ? map(node) : node;
}

/**
 * Whether folding joined some nodes. A group that has to stay apart, such as one of contextual
 * fetches, comes back as a new `Parallel` with as many nodes as before.
 */
function hasFewerNodes(next: PlanDraftNode, root: PlanDraftNode, count: number): boolean {
  if (next === root) {
    return false;
  }
  const nodes: ExecutableNode[] = [];
  collectExecutableNodes(next, nodes, {});
  return nodes.length < count;
}

function foldReadyFetches(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  let current = root;
  for (;;) {
    const graph = readNodeGraph(current);
    const joinable = joinableNodes(graph.nodes);
    let next = joinable.length ? foldSameReadyFetches(current, planCtx, graph, joinable) : current;
    if (!hasFewerNodes(next, current, graph.nodes.length)) {
      next = current;
    }
    if (next === current && joinable.length) {
      next = foldIntoLaterFetch(current, planCtx, graph, joinable);
    }
    if (next === current) {
      return mapBatchFetches(current, batch => joinSameTypeAliases(batch, graph.nodes, planCtx));
    }
    current = next;
  }
}

function foldByWave(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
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
  const next = foldEntityNodesByKey(
    root,
    planCtx,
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
    planCtx,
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
    { requireTrueBatchHttp: true },
  );
}
