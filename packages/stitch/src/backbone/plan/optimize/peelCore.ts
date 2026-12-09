import { isInterfaceType, isObjectType, isUnionType, Kind } from 'graphql';
import type { StitchingInfo } from '@graphql-tools/delegate';
import { selectionHasContextArguments } from '../../contextArguments.js';
import { orRunIf } from '../../runIf.js';
import type { StitchPlanNode } from '../../types.js';
import { allKnownSubschemas } from '../ownership.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { collectRequiresDeps, fetchDependsOn, tryUnionEntityFetches } from './dependsOnCore.js';
import { selectionSetKey } from './fetchKeys.js';
import {
  batchAliasFromEntityHop,
  hopCompletesIdList,
  mergeHopScheduleMeta,
} from './foldHelpers.js';
import type { EntityFetchHop } from './hopTypes.js';
import { sequenceContainsFetchDependingOn } from './packCore.js';
import { fetchFlattenPaths, pathsHaveNesting, toSeqOrSingle } from './paths.js';
import {
  collectExecutableFetches,
  mergeMultiPathFetches,
  resolveEntityGraphqlType,
} from './peelMore.js';
import { unionSelectionSets } from './requiresMore.js';

/**
 * Parallel(Sequence(entityFetch, …rest), siblings…) ->
 * Sequence(Parallel(entityFetch, siblings…), rest) when the entity hop does
 * not depend on any sibling. Pulls reviews@users into the same wave as
 * inventory∥reviews@TP (Hive wave 2).
 */
export function peelLeadingEntityFetches(
  node: StitchPlanNode,
  stitchingInfo: StitchingInfo,
  planCtx?: PlanCtx,
): StitchPlanNode {
  if (
    node.kind === 'Island' ||
    node.kind === 'Subscription' ||
    ((node.kind === 'Fetch' || node.kind === 'BatchFetch') && node.continue)
  ) {
    return node.continue
      ? {
          ...node,
          continue: peelLeadingEntityFetches(node.continue, stitchingInfo, planCtx),
        }
      : node;
  }
  if (node.kind === 'Condition') {
    return {
      ...node,
      ifClause: node.ifClause
        ? peelLeadingEntityFetches(node.ifClause, stitchingInfo, planCtx)
        : undefined,
      elseClause: node.elseClause
        ? peelLeadingEntityFetches(node.elseClause, stitchingInfo, planCtx)
        : undefined,
    };
  }
  if (node.kind === 'Sequence') {
    return {
      kind: 'Sequence',
      nodes: node.nodes.map(c => peelLeadingEntityFetches(c, stitchingInfo, planCtx)),
    };
  }
  if (node.kind !== 'Parallel' || node.nodes.length < 2) {
    return node;
  }
  const children = node.nodes.map(c => peelLeadingEntityFetches(c, stitchingInfo, planCtx));

  const lifted: Array<Extract<StitchPlanNode, { kind: 'Fetch' }>> = [];
  const rests: StitchPlanNode[] = [];
  const kept: StitchPlanNode[] = [];
  let changed = false;
  for (const child of children) {
    if (child.kind !== 'Sequence' || child.nodes.length < 2) {
      kept.push(child);
      continue;
    }
    const head = child.nodes[0]!;
    if (head.kind !== 'Fetch' || !head.entityTypeName || head.rootField) {
      kept.push(child);
      continue;
    }
    // Never peel @requires-bearing hops - providers must stay ordered.
    if (collectRequiresDeps(stitchingInfo, head).length > 0) {
      kept.push(child);
      continue;
    }
    const siblings = children.filter(c => c !== child);
    const blocked = siblings.some(
      sib =>
        sequenceContainsFetchDependingOn(sib, head, stitchingInfo, planCtx) ||
        (sib.kind === 'Fetch'
          ? fetchDependsOn(stitchingInfo, head, sib, undefined, planCtx)
          : false) ||
        collectFetchesDeep(sib).some(f =>
          fetchDependsOn(stitchingInfo, head, f, undefined, planCtx),
        ),
    );
    if (blocked) {
      kept.push(child);
      continue;
    }
    lifted.push(head);
    rests.push(toSeqOrSingle(child.nodes.slice(1)));
    changed = true;
  }
  if (!changed) {
    return { kind: 'Parallel', nodes: children };
  }
  // Heads + untouched siblings run together; peeled rests continue after
  // (products@users must not race its reviews@users provider).
  // Unwrap Parallel-of-Fetches siblings so reviews@TP sits next to
  // reviews@users for BatchFetch - without flattening arbitrary nests.
  const wave: StitchPlanNode[] = [...lifted];
  for (const k of kept) {
    if (
      k.kind === 'Parallel' &&
      k.nodes.every(n => n.kind === 'Fetch' && Boolean(n.entityTypeName) && !n.rootField)
    ) {
      wave.push(...k.nodes);
    } else {
      wave.push(k);
    }
  }
  return toSeqOrSingle([
    { kind: 'Parallel', nodes: wave },
    ...(rests.length === 1
      ? rests
      : rests.length > 1
        ? [{ kind: 'Parallel' as const, nodes: rests }]
        : []),
  ]);
}

export function collectFetchesDeep(
  node: StitchPlanNode,
): Array<Extract<StitchPlanNode, { kind: 'Fetch' }>> {
  const out: Array<Extract<StitchPlanNode, { kind: 'Fetch' }>> = [];
  collectExecutableFetches(node, out);
  return out;
}

/**
 * Sequence(…, Fetch(products@users), Parallel(accounts, products_deep), …)
 * -> Sequence(…, Parallel(products@users, accounts, products_deep), …)
 * when products@users is independent of the Parallel children.
 */
export function compressProductsIntoDeepWave(
  node: StitchPlanNode,
  stitchingInfo: StitchingInfo,
  planCtx?: PlanCtx,
): StitchPlanNode {
  if (
    node.kind === 'Island' ||
    node.kind === 'Subscription' ||
    ((node.kind === 'Fetch' || node.kind === 'BatchFetch') && node.continue)
  ) {
    return node.continue
      ? {
          ...node,
          continue: compressProductsIntoDeepWave(node.continue, stitchingInfo, planCtx),
        }
      : node;
  }
  if (node.kind === 'Condition') {
    return {
      ...node,
      ifClause: node.ifClause
        ? compressProductsIntoDeepWave(node.ifClause, stitchingInfo, planCtx)
        : undefined,
      elseClause: node.elseClause
        ? compressProductsIntoDeepWave(node.elseClause, stitchingInfo, planCtx)
        : undefined,
    };
  }
  if (node.kind === 'Parallel') {
    return {
      kind: 'Parallel',
      nodes: node.nodes.map(c => compressProductsIntoDeepWave(c, stitchingInfo, planCtx)),
    };
  }
  if (node.kind !== 'Sequence') {
    return node;
  }
  const nodes = node.nodes.map(c => compressProductsIntoDeepWave(c, stitchingInfo, planCtx));
  const flat: StitchPlanNode[] = [];
  for (const n of nodes) {
    if (n.kind === 'Sequence') {
      flat.push(...n.nodes);
    } else {
      flat.push(n);
    }
  }
  for (let i = 0; i + 1 < flat.length; i++) {
    const cur = flat[i]!;
    const next = flat[i + 1]!;
    if (cur.kind !== 'Fetch' || !cur.entityTypeName || next.kind !== 'Parallel') {
      continue;
    }
    // Only fold into a deep wave that already has the same entity selection
    // (Hive products@users ∪ products_deep). Avoid lifting unrelated hops
    // into arbitrary Parallels (complex-entity-call).
    const curKey = `${cur.subschema.name}|${cur.entityTypeName}|${selectionSetKey(cur.selectionSet)}`;
    const hasMatch = next.nodes.some(
      n =>
        n.kind === 'Fetch' &&
        !n.rootField &&
        `${n.subschema.name}|${n.entityTypeName}|${selectionSetKey(n.selectionSet)}` === curKey,
    );
    if (!hasMatch) {
      continue;
    }
    const midFetches = collectFetchesDeep(next);
    if (
      midFetches.some(
        m =>
          fetchDependsOn(stitchingInfo, cur, m, undefined, planCtx) ||
          fetchDependsOn(stitchingInfo, m, cur, undefined, planCtx),
      )
    ) {
      continue;
    }
    // Merge same-type same-selection entity Fetches into multi-path (Hive
    // products wave) while keeping other Parallel children.
    const parallelNodes: StitchPlanNode[] = [cur, ...next.nodes];
    const byKey = new Map<string, Array<Extract<StitchPlanNode, { kind: 'Fetch' }>>>();
    const others: StitchPlanNode[] = [];
    for (const n of parallelNodes) {
      if (n.kind === 'Fetch' && n.entityTypeName && !n.rootField) {
        const key = `${n.subschema.name}|${n.entityTypeName}|${selectionSetKey(n.selectionSet)}`;
        let list = byKey.get(key);
        if (!list) {
          list = [];
          byKey.set(key, list);
        }
        list.push(n);
      } else {
        others.push(n);
      }
    }
    const mergedParallel: StitchPlanNode[] = [...others];
    for (const group of byKey.values()) {
      mergedParallel.push(group.length > 1 ? mergeMultiPathFetches(group) : group[0]!);
    }
    flat.splice(i, 2, {
      kind: 'Parallel',
      nodes: mergedParallel,
    });
    return compressProductsIntoDeepWave(toSeqOrSingle(flat), stitchingInfo, planCtx);
  }
  return toSeqOrSingle(flat);
}

/**
 * Possible runtime object type names for an entity hop type. Concrete → self;
 * interface/union → possible types from the first subschema that defines it.
 */
export function possibleEntityTypeNames(
  stitchingInfo: StitchingInfo,
  typeName: string,
): Set<string> {
  const t = resolveEntityGraphqlType(stitchingInfo, typeName);
  if (t == null) {
    return new Set();
  }
  if (isObjectType(t)) {
    return new Set([t.name]);
  }
  if (isInterfaceType(t) || isUnionType(t)) {
    for (const sub of allKnownSubschemas(stitchingInfo)) {
      const local = sub.schema.getType(typeName);
      if (
        local &&
        (isInterfaceType(local) || isUnionType(local)) &&
        'getPossibleTypes' in sub.schema
      ) {
        try {
          const possibles = sub.schema.getPossibleTypes(local as any);
          if (possibles?.length) {
            return new Set(possibles.map((p: { name: string }) => p.name));
          }
        } catch {
          // fall through
        }
      }
    }
    // Fallback: collect object types implementing the interface name
    const out = new Set<string>();
    for (const sub of allKnownSubschemas(stitchingInfo)) {
      for (const typ of Object.values(sub.schema.getTypeMap())) {
        if (!isObjectType(typ)) continue;
        if (isInterfaceType(t) && typ.getInterfaces().some(i => i.name === typeName)) {
          out.add(typ.name);
        }
      }
    }
    return out;
  }
  return new Set();
}

/**
 * When entity types nest (Book possibles ⊆ Product possibles) under the same
 * flatten paths, merge into one Fetch on the covering type with inline
 * fragments for more-specific selections (Product||Book → one hop).
 *
 * Same concrete type twice (Post comments-bridge ‖ Post.author @requires) must
 * stay split — covering coalescence would wrap author in `... on Post` and
 * schedule it before nested requires providers.
 */
export function tryCoalesceOverlappingEntityFetches(
  stitchingInfo: StitchingInfo,
  fetches: Array<Extract<StitchPlanNode, { kind: 'Fetch' }>>,
): Extract<StitchPlanNode, { kind: 'Fetch' }> | null {
  if (fetches.length < 2) {
    return null;
  }
  const distinctTypes = new Set(fetches.map(f => f.entityTypeName));
  if (distinctTypes.size < 2) {
    return null;
  }
  const annotated = fetches.map(f => ({
    f,
    set: possibleEntityTypeNames(stitchingInfo, f.entityTypeName!),
  }));
  if (annotated.some(a => a.set.size === 0)) {
    return null;
  }
  // Covering type: possibles ⊇ every other type's possibles (widest abstract).
  // Require a strict superset vs at least one peer so Post||Post never merges.
  let cover: (typeof annotated)[number] | null = null;
  for (const cand of annotated) {
    const coversAll = annotated.every(o => {
      for (const n of o.set) {
        if (!cand.set.has(n)) {
          return false;
        }
      }
      return true;
    });
    if (!coversAll) {
      continue;
    }
    // Wider when possibles are a strict superset, or when an abstract
    // (interface/union) covers a concrete with the same possible set —
    // Product possibles === Book possibles === {Book} still needs one
    // covering Product hop (fold-reuse). Same concrete twice (Post||Post)
    // stays split: neither side is abstract.
    const strictlyWider = annotated.some(o => {
      if (o === cand) {
        return false;
      }
      if (![...o.set].every(n => cand.set.has(n))) {
        return false;
      }
      if (cand.set.size > o.set.size) {
        return true;
      }
      const candAbstract = !cand.set.has(cand.f.entityTypeName!);
      const oConcrete = o.set.has(o.f.entityTypeName!);
      return (
        candAbstract &&
        oConcrete &&
        cand.f.entityTypeName !== o.f.entityTypeName &&
        cand.set.size === o.set.size
      );
    });
    if (!strictlyWider) {
      continue;
    }
    if (!cover || cand.set.size > cover.set.size) {
      cover = cand;
    }
  }
  if (!cover) {
    return null;
  }
  // Same flatten-path set (same-root Product||Book). Multi-path unions stay
  // on BatchFetch / mergeMultiPathFetches.
  const pathKey = (f: Extract<StitchPlanNode, { kind: 'Fetch' }>) =>
    fetchFlattenPaths(f)
      .map(p => p.join('\0'))
      .sort()
      .join('/');
  const pk0 = pathKey(fetches[0]!);
  if (!pk0 || fetches.some(f => pathKey(f) !== pk0)) {
    return null;
  }
  if (pathsHaveNesting(fetchFlattenPaths(cover.f))) {
    return null;
  }
  // Covering type must own a merge config on this subschema.
  if (!cover.f.subschema.merge?.[cover.f.entityTypeName!]) {
    return null;
  }

  let selectionSet = cover.f.selectionSet;
  for (const o of annotated) {
    if (o === cover) {
      continue;
    }
    const typeName = o.f.entityTypeName!;
    selectionSet = unionSelectionSets(selectionSet, {
      kind: Kind.SELECTION_SET,
      selections: [
        {
          kind: Kind.INLINE_FRAGMENT,
          typeCondition: {
            kind: Kind.NAMED_TYPE,
            name: { kind: Kind.NAME, value: typeName },
          },
          selectionSet: o.f.selectionSet,
        },
      ],
    });
  }

  let runIf = cover.f.runIf;
  for (const o of annotated) {
    if (o === cover) continue;
    runIf = orRunIf(runIf, o.f.runIf);
  }

  return mergeHopScheduleMeta(
    {
      kind: 'Fetch',
      subschema: cover.f.subschema,
      entityTypeName: cover.f.entityTypeName,
      selectionSet,
      flattenPaths: fetchFlattenPaths(cover.f),
      runIf,
    },
    annotated.map(a => a.f),
  );
}

/**
 * Collapse same-subschema entity Fetches into covering Fetch / multi-path /
 * BatchFetch. Shared by Parallel grouping and wave fold.
 */
export function collapseSameSubschemaEntityFetches(
  stitchingInfo: StitchingInfo,
  group: EntityFetchHop[],
): StitchPlanNode {
  if (group.length === 0) {
    throw new Error('collapseSameSubschemaEntityFetches: empty group');
  }
  if (group.length === 1) {
    return group[0]!;
  }

  const byEntityType = new Map<string, EntityFetchHop[]>();
  for (const g of group) {
    const tk = g.entityTypeName;
    let list = byEntityType.get(tk);
    if (!list) {
      list = [];
      byEntityType.set(tk, list);
    }
    list.push(g);
  }
  const collapsed: EntityFetchHop[] = [];
  for (const typeGroup of byEntityType.values()) {
    const united = tryUnionEntityFetches(stitchingInfo, typeGroup);
    if (united) {
      collapsed.push(united as EntityFetchHop);
      continue;
    }
    if (typeGroup.length === 1) {
      collapsed.push(typeGroup[0]!);
      continue;
    }
    const sameSel =
      typeGroup.every(
        g => selectionSetKey(g.selectionSet) === selectionSetKey(typeGroup[0]!.selectionSet),
      ) && !pathsHaveNesting(typeGroup.flatMap(fetchFlattenPaths));
    if (sameSel) {
      collapsed.push(mergeMultiPathFetches(typeGroup) as EntityFetchHop);
    } else {
      collapsed.push(...typeGroup);
    }
  }

  if (collapsed.length === 1) {
    return collapsed[0]!;
  }

  const covering = tryCoalesceOverlappingEntityFetches(stitchingInfo, collapsed);
  if (covering) {
    return covering;
  }

  // Keep contextual hops out of shared BatchFetch (no arg injection there).
  const ordinary: EntityFetchHop[] = [];
  const contextual: EntityFetchHop[] = [];
  for (const g of collapsed) {
    if (
      selectionHasContextArguments(stitchingInfo, g.subschema, g.entityTypeName, g.selectionSet)
    ) {
      contextual.push(g);
    } else {
      ordinary.push(g);
    }
  }
  if (contextual.length && ordinary.length === 0) {
    return contextual.length === 1 ? contextual[0]! : { kind: 'Parallel', nodes: contextual };
  }
  if (contextual.length && ordinary.length) {
    // Ordinary BatchFetch must own only ordinary hops' completion IDs so
    // withFoldScheduleMeta does not give contextual completesIds to both
    // Parallel children.
    const ordinaryCompletesIds = [...new Set(ordinary.flatMap(hopCompletesIdList))];
    const batchOrdinary =
      ordinary.length === 1
        ? ordinary[0]!
        : ({
            kind: 'BatchFetch' as const,
            id: ordinaryCompletesIds[0],
            completesIds: ordinaryCompletesIds.length ? ordinaryCompletesIds : undefined,
            subschema: ordinary[0]!.subschema,
            aliases: ordinary.map((g, i) => batchAliasFromEntityHop(g, i)),
            runIf: ordinary.reduce(
              (acc: ReturnType<typeof orRunIf>, g) => orRunIf(acc, g.runIf),
              ordinary[0]!.runIf as ReturnType<typeof orRunIf>,
            ),
          } satisfies StitchPlanNode);
    return {
      kind: 'Parallel',
      nodes: [batchOrdinary, ...contextual],
    };
  }

  const batchCompletesIds = [...new Set(collapsed.flatMap(hopCompletesIdList))];
  return {
    kind: 'BatchFetch',
    id: batchCompletesIds[0],
    completesIds: batchCompletesIds.length ? batchCompletesIds : undefined,
    subschema: collapsed[0]!.subschema,
    aliases: collapsed.map((g, i) => batchAliasFromEntityHop(g, i)),
    runIf: collapsed.reduce(
      (acc: ReturnType<typeof orRunIf>, g) => orRunIf(acc, g.runIf),
      collapsed[0]!.runIf as ReturnType<typeof orRunIf>,
    ),
  };
}
