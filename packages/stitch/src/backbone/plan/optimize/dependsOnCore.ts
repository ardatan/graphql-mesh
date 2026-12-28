import { Kind } from 'graphql';
import type { FieldNode, FragmentDefinitionNode } from 'graphql';
import type { StitchingInfo } from '@graphql-tools/delegate';
import { memoize1 } from '@graphql-tools/utils';
import { selectionHasContextArguments } from '../../contextArguments.js';
import { orRunIf } from '../../runIf.js';
import type { PathSegment, PlanDraftNode } from '../../types.js';
import {
  memoFetchDependsOn,
  memoFetchFlattenPaths,
  memoRequiresDeps,
  memoSelectedFieldNames,
  memoSelectionSetKey,
} from '../planCaches.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { selectionSafeForNestedPathMerge } from './batchShape.js';
import { contextProviderPathPrefix, selectionProducesPathSuffix } from './dependsOnHelpers.js';
import {
  collectContextNeeds,
  earlierProvidesContextAtProvider,
  entityKeyDependsOn,
  nestedEntityKeyDependsOn,
  resolveToArgsDependsOn,
} from './dependsOnMore.js';
import { entityTypeKey, fieldArgsKey, selectionSetKey } from './fetchKeys.js';
import { mergeNodeDependencyMeta } from './foldHelpers.js';
import {
  entityPathsRelated,
  fetchFlattenPaths,
  pathIsPrefix,
  pathsEqual,
  pathsHaveNesting,
} from './paths.js';
import {
  collectSelectedFieldNames,
  findMergeFieldConfig,
  requiresTreeNeedsExternalFollowUp,
} from './requires.js';
import {
  requiresDepsForField,
  resolveSubschemaForUnion,
  selectionsCompatibleForUnion,
  unionSelectionSets,
} from './requiresMore.js';

/**
 * Collect @requires deps for every field in a Fetch selection. Used both for
 * selection-union safety (arg conflicts) and wave dependency edges.
 */
export function collectRequiresDeps(
  stitchingInfo: StitchingInfo,
  fetch: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  planCtx?: PlanCtx,
): FieldNode[] {
  const compute = (): FieldNode[] => {
    if (!fetch.entityTypeName) {
      return [];
    }
    const deps: FieldNode[] = [];
    for (const sel of fetch.selectionSet.selections) {
      if (sel.kind !== Kind.FIELD) {
        continue;
      }
      deps.push(
        ...requiresDepsForField(
          stitchingInfo,
          fetch.subschema,
          fetch.entityTypeName,
          sel.name.value,
          planCtx,
        ),
      );
    }
    return deps;
  };
  return planCtx ? memoRequiresDeps(planCtx, fetch, compute) : compute();
}

/**
 * True when two selections can share one _entities Fetch: no @requires key
 * argument conflicts (requires-with-argument-conflict must stay split).
 */
export function requiresArgsCompatible(
  stitchingInfo: StitchingInfo,
  a: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  b: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  planCtx?: PlanCtx,
): boolean {
  const byName = new Map<string, string>();
  for (const dep of [
    ...collectRequiresDeps(stitchingInfo, a, planCtx),
    ...collectRequiresDeps(stitchingInfo, b, planCtx),
  ]) {
    const args = fieldArgsKey(dep);
    const prev = byName.get(dep.name.value);
    if (prev != null && prev !== args) {
      return false;
    }
    byName.set(dep.name.value, args);
  }
  return true;
}

/**
 * Merge entity Fetches on the same subgraph type into one multi-path Fetch
 * with a unioned selection when @requires keys don't conflict.
 */
export function tryUnionEntityFetches(
  stitchingInfo: StitchingInfo,
  fetches: Array<Extract<PlanDraftNode, { kind: 'Fetch' }>>,
  planCtx?: PlanCtx,
  { nestedPaths = false }: { nestedPaths?: boolean } = {},
): Extract<PlanDraftNode, { kind: 'Fetch' }> | null {
  if (fetches.length < 2) {
    return null;
  }
  const typeKey = entityTypeKey(fetches[0]!);
  if (!typeKey || fetches.some(f => entityTypeKey(f) !== typeKey)) {
    return null;
  }
  const pathMap = new Map<string, PathSegment[]>();
  for (const p of fetches.flatMap(fetchFlattenPaths)) {
    pathMap.set(p.join('\0'), p);
  }
  const paths = [...pathMap.values()];
  if (!paths.length || (!nestedPaths && pathsHaveNesting(paths))) {
    return null;
  }
  // Do not union different field sets across different flatten paths when any
  // side has @requires - that would dependencies shippingEstimate on deep paths
  // before PRODUCTS weight is available (Hive keeps those waves separate).
  const pathKeys = new Set(
    fetches.map(f =>
      fetchFlattenPaths(f)
        .map(p => p.join('\0'))
        .sort()
        .join('/'),
    ),
  );
  const requiresCounts = fetches.map(f => collectRequiresDeps(stitchingInfo, f, planCtx).length);
  const fetchesWithRequires = requiresCounts.filter(n => n > 0).length;
  // At most one node in the union may carry @requires fields. This allows
  // inStock (no requires) ∪ shippingEstimate, but keeps requires-circular /
  // requires-with-argument sibling computed fields in separate Fetches.
  if (fetchesWithRequires > 1) {
    return null;
  }
  if (pathKeys.size > 1 && fetchesWithRequires > 0) {
    return null;
  }
  for (let i = 0; i < fetches.length; i++) {
    for (let j = i + 1; j < fetches.length; j++) {
      if (!requiresArgsCompatible(stitchingInfo, fetches[i]!, fetches[j]!, planCtx)) {
        return null;
      }
      if (!selectionsCompatibleForUnion(fetches[i]!.selectionSet, fetches[j]!.selectionSet)) {
        return null;
      }
    }
  }
  let selectionSet = fetches[0]!.selectionSet;
  for (let i = 1; i < fetches.length; i++) {
    selectionSet = unionSelectionSets(selectionSet, fetches[i]!.selectionSet);
  }
  // Reject unions where one selected field @requires another selected
  // computed field (requires-circular: byExpert needs byNovice first).
  const selected = collectSelectedFieldNames(selectionSet);
  // Prefer the computed-isolation Subschema clone that owns @requires fields
  // (shippingEstimate). The base INVENTORY clone has empty merge.fields and
  // would omit price/weight from representations if used for the union.
  let template = fetches[0]!;
  for (let i = 0; i < fetches.length; i++) {
    if (requiresCounts[i]! > 0) {
      template = fetches[i]!;
      break;
    }
  }
  for (const name of selected) {
    const deps = requiresDepsForField(
      stitchingInfo,
      template.subschema,
      template.entityTypeName!,
      name,
      planCtx,
    );
    for (const dep of deps) {
      if (dep.name.value === name || !selected.has(dep.name.value)) {
        continue;
      }
      const depMerge = findMergeFieldConfig(
        stitchingInfo,
        template.subschema,
        template.entityTypeName!,
        dep.name.value,
        planCtx,
      );
      if (depMerge?.selectionSet || depMerge?.computed) {
        return null;
      }
      // requires-with-argument: author @requires comments { authorId } where
      // authorId is external on D. Uniting the comments bridge with author
      // would fetch author before Comment.authorId is resolved on C.
      if (
        dep.selectionSet &&
        requiresTreeNeedsExternalFollowUp(template.subschema, template.entityTypeName!, dep)
      ) {
        return null;
      }
    }
  }
  const subschema = resolveSubschemaForUnion(stitchingInfo, template, selected);
  let runIf = fetches[0]!.runIf;
  for (let i = 1; i < fetches.length; i++) {
    runIf = orRunIf(runIf, fetches[i]!.runIf);
  }
  // Preserve every source node's completion IDs / dependsOn — callers may have
  // expanded a BatchFetch that already carried dependencies meta.
  return mergeNodeDependencyMeta(
    {
      kind: 'Fetch',
      subschema,
      entityTypeName: template.entityTypeName,
      selectionSet,
      flattenPaths: paths,
      runIf,
    },
    fetches,
  );
}

/**
 * Does `later` need `earlier` to complete first? Path production or @requires.
 */
export function fetchDependsOn(
  stitchingInfo: StitchingInfo,
  later: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  earlier: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  fragments?: Record<string, FragmentDefinitionNode>,
  planCtx?: PlanCtx,
): boolean {
  const compute = (): boolean =>
    fetchDependsOnUncached(stitchingInfo, later, earlier, fragments, planCtx);
  // Cache only the planning path. Explicit fragment tables can differ from planCtx.
  if (planCtx && fragments == null) {
    return memoFetchDependsOn(planCtx, later, earlier, compute);
  }
  return compute();
}

/** Finds every one of `fetches` that a fetch waits for, directly or through others. */
export function waitsAmong(
  fetches: readonly Extract<PlanDraftNode, { kind: 'Fetch' }>[],
  planCtx: PlanCtx,
): (fetch: Extract<PlanDraftNode, { kind: 'Fetch' }>) => ReadonlySet<PlanDraftNode> {
  const producersOf = memoize1((fetch: Extract<PlanDraftNode, { kind: 'Fetch' }>) =>
    fetches.filter(
      other =>
        other !== fetch && fetchDependsOn(planCtx.stitchingInfo, fetch, other, undefined, planCtx),
    ),
  );
  return memoize1(fetch => {
    // A set grows while it is iterated.
    const waits = new Set(producersOf(fetch));
    for (const other of waits) {
      for (const producer of producersOf(other)) {
        waits.add(producer);
      }
    }
    return waits;
  });
}

function fetchDependsOnUncached(
  stitchingInfo: StitchingInfo,
  later: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  earlier: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  fragments: Record<string, FragmentDefinitionNode> | undefined,
  planCtx: PlanCtx | undefined,
): boolean {
  const frags = fragments ?? planCtx?.fragments;
  const laterPaths = planCtx
    ? memoFetchFlattenPaths(planCtx, later, () => fetchFlattenPaths(later))
    : fetchFlattenPaths(later);
  const earlierPaths = planCtx
    ? memoFetchFlattenPaths(planCtx, earlier, () => fetchFlattenPaths(earlier))
    : fetchFlattenPaths(earlier);
  // Entity fetches whose flatten paths neither match nor nest cannot produce
  // each other's keys or requires fields. `@fromContext` can still cross
  // sibling paths, such as `people.preferences` feeding `people.orders.locale`.
  if (
    !earlier.rootField &&
    !later.rootField &&
    earlierPaths.length &&
    laterPaths.length &&
    !entityPathsRelated(laterPaths, earlierPaths)
  ) {
    return contextProviderDependsOn(stitchingInfo, later, earlier, planCtx);
  }
  if (earlier.rootField) {
    const rk = earlier.rootField.alias?.value ?? earlier.rootField.name.value;
    // Root Fetch produces the top segment; also check nested selection under it.
    for (const lp of laterPaths) {
      if (lp[0] !== rk) {
        continue;
      }
      if (lp.length === 1) {
        return true;
      }
      if (selectionProducesPathSuffix(earlier.selectionSet, lp.slice(1), frags)) {
        return true;
      }
    }
  }

  for (const lp of laterPaths) {
    for (const ep of earlierPaths) {
      if (!pathIsPrefix(ep, lp)) {
        continue;
      }
      // Multi-path peers: if `earlier` also fetches at `lp`, it is not a
      // parent producer of that path (both own it). Counting it created
      // A↔B cycles (many-plans f12↔f104) that strip then severed, nulling
      // nested leaves like n0.n4.n3.n2.f4.
      if (earlierPaths.some(p => pathsEqual(p, lp))) {
        continue;
      }
      const suffix = lp.slice(ep.length);
      if (selectionProducesPathSuffix(earlier.selectionSet, suffix, frags)) {
        return true;
      }
    }
  }

  // Same-path key bridge: earlier selects a field later needs as an
  // entity key (Book.id on B before C.author; Product.pid on LINK before PRICE).
  if (entityKeyDependsOn(stitchingInfo, later, earlier, planCtx)) {
    return true;
  }
  // `@resolveTo` argsFromParent: earlier same-path Fetch must enrich parent
  // fields (authorId) before the resolveToWrite node reads them.
  if (resolveToArgsDependsOn(later, earlier, planCtx)) {
    return true;
  }
  // Nested key enrichment: ProductList@{topProducts} keys on
  // `products { id pid }` so LINK@products must complete first.
  if (nestedEntityKeyDependsOn(stitchingInfo, later, earlier, planCtx)) {
    return true;
  }
  // `@fromContext`: earlier node must produce the provider selection.
  if (contextProviderDependsOn(stitchingInfo, later, earlier, planCtx)) {
    return true;
  }

  const reqDeps = collectRequiresDeps(stitchingInfo, later, planCtx).filter(
    d => d.name.value !== '__typename',
  );
  if (!reqDeps.length) {
    return false;
  }
  const reqNames = new Set(reqDeps.map(d => d.name.value));

  // Nested requires provider: earlier sits under later's path
  // (Post@feed needs Author@feed.author for byNovice @requires author { … }).
  for (const lp of laterPaths) {
    for (const ep of earlierPaths) {
      if (!(pathIsPrefix(lp, ep) && ep.length > lp.length)) {
        continue;
      }
      const childKey = String(ep[lp.length]);
      if (reqDeps.some(d => (d.alias?.value ?? d.name.value) === childKey)) {
        return true;
      }
    }
  }

  const provided = new Set(
    planCtx
      ? memoSelectedFieldNames(planCtx, earlier, () =>
          collectSelectedFieldNames(earlier.selectionSet),
        )
      : collectSelectedFieldNames(earlier.selectionSet),
  );
  provided.delete('__typename');
  let providesNeeded = false;
  for (const n of reqNames) {
    if (provided.has(n)) {
      providesNeeded = true;
      break;
    }
  }
  if (!providesNeeded) {
    return false;
  }
  // Requires edge only if paths relate (same / ancestor / root).
  if (earlier.rootField) {
    const rk = earlier.rootField.alias?.value ?? earlier.rootField.name.value;
    if (laterPaths.some(lp => lp[0] === rk)) {
      return true;
    }
  }
  for (const lp of laterPaths) {
    for (const ep of earlierPaths) {
      // earlier must be at the same path or an ancestor path of later -
      // a deeper Fetch cannot satisfy requires for a shallower one.
      if (pathsEqual(lp, ep) || pathIsPrefix(ep, lp)) {
        return true;
      }
    }
  }
  return false;
}

export function contextProviderDependsOn(
  stitchingInfo: StitchingInfo,
  later: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  earlier: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  planCtx?: PlanCtx,
): boolean {
  const schema = planCtx?.schema;
  if (!schema || !later.entityTypeName || !later.selectionSet || !earlier.selectionSet) {
    return false;
  }
  if (
    !selectionHasContextArguments(
      stitchingInfo,
      later.subschema,
      later.entityTypeName,
      later.selectionSet,
      planCtx,
    )
  ) {
    return false;
  }
  const needs = collectContextNeeds(
    schema,
    stitchingInfo,
    later.subschema,
    later.entityTypeName,
    later.selectionSet,
    [],
    planCtx,
  );
  if (!needs.length) {
    return false;
  }
  const laterPaths = planCtx
    ? memoFetchFlattenPaths(planCtx, later, () => fetchFlattenPaths(later))
    : fetchFlattenPaths(later);
  const earlierPaths = planCtx
    ? memoFetchFlattenPaths(planCtx, earlier, () => fetchFlattenPaths(earlier))
    : fetchFlattenPaths(earlier);
  const provided = planCtx
    ? memoSelectedFieldNames(planCtx, earlier, () =>
        collectSelectedFieldNames(earlier.selectionSet),
      )
    : collectSelectedFieldNames(earlier.selectionSet);

  for (const need of needs) {
    for (const lp of laterPaths) {
      const providerPath = contextProviderPathPrefix(schema, lp, need.providers, planCtx);
      if (!providerPath) {
        continue;
      }
      if (earlier.rootField) {
        const rk = earlier.rootField.alias?.value ?? earlier.rootField.name.value;
        const rootPath: PathSegment[] = [rk];
        if (earlierProvidesContextAtProvider(rootPath, providerPath, need.path, provided)) {
          return true;
        }
      }
      for (const ep of earlierPaths) {
        if (earlierProvidesContextAtProvider(ep, providerPath, need.path, provided)) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Absorb overlapping same-subgraph entity fields across two Fetches without
 * sinking a @requires node earlier than its providers. Non-requires fields
 * (inStock) join the requires-bearing node (shippingEstimate) at that node's
 * existing position, so one inventory selection covers both fields.
 */
export function tryAbsorbFetches(
  stitchingInfo: StitchingInfo,
  earlier: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  later: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  intervening: Array<Extract<PlanDraftNode, { kind: 'Fetch' }>>,
  planCtx: PlanCtx,
  dependsOnFetch?: (
    later: Extract<PlanDraftNode, { kind: 'Fetch' }>,
    earlier: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  ) => boolean,
): {
  earlier: Extract<PlanDraftNode, { kind: 'Fetch' }> | null;
  later: Extract<PlanDraftNode, { kind: 'Fetch' }> | null;
} | null {
  if (entityTypeKey(earlier) !== entityTypeKey(later)) {
    return null;
  }
  const aPaths = memoFetchFlattenPaths(planCtx, earlier, () => fetchFlattenPaths(earlier));
  const bPaths = memoFetchFlattenPaths(planCtx, later, () => fetchFlattenPaths(later));
  // Identical selections on (possibly different) paths -> one multi-path Fetch
  // (topProducts inventory ∥ reviews->product inventory). Avoids duplicate
  // upstream `_entities` calls that inflate OTEL subgraph.execute counts.
  // Refuse when paths nest: the same AST under a deeper flatten path resolves
  // the wrong relative fields (many-plans: Node@n0 selection `n2 { n0 { n3 {
  // f4 } } }` applied at n0.n4.n3 misses leaf n2.f4).
  if (
    memoSelectionSetKey(planCtx, earlier, () => selectionSetKey(earlier.selectionSet)) ===
    memoSelectionSetKey(planCtx, later, () => selectionSetKey(later.selectionSet))
  ) {
    const pathKeys = new Set(aPaths.map(p => p.join('\0')));
    const mergedPaths = [...aPaths];
    for (const p of bPaths) {
      const key = p.join('\0');
      if (!pathKeys.has(key)) {
        pathKeys.add(key);
        mergedPaths.push(p);
      }
    }
    // Nested / unequal-depth flatten paths: leaf-only OR entity-absolute
    // selections (no nested key-bearing entities — attributes { name }, plans
    // { code }) are safe under _entities. Path-relative deep trees that
    // navigate key-bearing types (many-plans n2 { n0 { n3 { f4 } } }) must
    // stay split.
    if (!selectionSafeForNestedPathMerge(earlier, stitchingInfo, planCtx)) {
      if (pathsHaveNesting(mergedPaths)) {
        return null;
      }
      const depths = new Set(mergedPaths.map(p => p.length));
      if (depths.size > 1) {
        return null;
      }
    }
    const united: Extract<PlanDraftNode, { kind: 'Fetch' }> = {
      ...earlier,
      flattenPaths: mergedPaths,
    };
    const depends = (node: Extract<PlanDraftNode, { kind: 'Fetch' }>, on: typeof node) =>
      dependsOnFetch
        ? dependsOnFetch(node, on)
        : fetchDependsOn(stitchingInfo, node, on, undefined, planCtx);
    const laterNeedsMid = intervening.some(mid => depends(later, mid));
    const midNeedsEarlier = intervening.some(mid => depends(mid, earlier));
    // Prefer dropping the node that is safe to absorb without breaking
    // provider->requires ordering around intervening fetches.
    if (laterNeedsMid && !midNeedsEarlier) {
      return {
        earlier: null,
        later: { ...united, subschema: later.subschema },
      };
    }
    if (!laterNeedsMid) {
      return { earlier: united, later: null };
    }
    return null;
  }
  const bKeys = new Set(bPaths.map(p => p.join('\0')));
  const common = aPaths.filter(p => bKeys.has(p.join('\0')));
  if (!common.length) {
    return null;
  }
  const commonKeys = new Set(common.map(p => p.join('\0')));
  const aFullyInCommon = common.length === aPaths.length;
  // A path can be listed more than once, so equal lengths do not mean equal paths.
  const bFullyInCommon =
    common.length === bPaths.length && bPaths.every(p => commonKeys.has(p.join('\0')));
  if (!aFullyInCommon && !bFullyInCommon) {
    return null;
  }

  const aCommon: Extract<PlanDraftNode, { kind: 'Fetch' }> = {
    ...earlier,
    flattenPaths: common,
  };
  const bCommon: Extract<PlanDraftNode, { kind: 'Fetch' }> = {
    ...later,
    flattenPaths: common,
  };
  const united = tryUnionEntityFetches(stitchingInfo, [aCommon, bCommon], planCtx);
  if (!united) {
    return null;
  }

  const aReq = collectRequiresDeps(stitchingInfo, earlier, planCtx).length > 0;
  const bReq = collectRequiresDeps(stitchingInfo, later, planCtx).length > 0;

  // Only later carries @requires: merge into later so requires stay after any
  // providers sitting between the two nodes (deep PRODUCTS before inventory).
  if (bReq && !aReq) {
    if (!aFullyInCommon || !bFullyInCommon) {
      return null;
    }
    // Do not drop `earlier` if a node between still needs it (requires-circular:
    // Post.author must stay before Author.yearsOfExperience before byNovice).
    for (const mid of intervening) {
      const midNeedsEarlier = dependsOnFetch
        ? dependsOnFetch(mid, earlier)
        : fetchDependsOn(stitchingInfo, mid, earlier, undefined, planCtx);
      if (midNeedsEarlier) {
        return null;
      }
    }
    return { earlier: null, later: united };
  }

  // Later has no @requires (or earlier already has them): merge into earlier.
  // Refuse if later still needs an intervening provider.
  for (const mid of intervening) {
    const laterNeedsMid = dependsOnFetch
      ? dependsOnFetch(later, mid)
      : fetchDependsOn(stitchingInfo, later, mid, undefined, planCtx);
    if (laterNeedsMid) {
      return null;
    }
  }
  if (aFullyInCommon && bFullyInCommon) {
    return { earlier: united, later: null };
  }
  if (aFullyInCommon && !bFullyInCommon) {
    const bRest = bPaths.filter(p => !commonKeys.has(p.join('\0')));
    return {
      earlier: united,
      later: {
        ...later,
        flattenPaths: bRest,
      },
    };
  }
  return null;
}
