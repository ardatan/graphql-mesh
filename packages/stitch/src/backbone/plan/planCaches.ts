import type { FieldNode, SelectionSetNode } from 'graphql';
import type { MergedFieldConfig, StitchingInfo, Subschema } from '@graphql-tools/delegate';
import type { PathSegment, PlanDraftNode } from '../types.js';
import type { PlanCtx } from './resolveTo/deps.js';

type EntityFetch = Extract<PlanDraftNode, { kind: 'Fetch' }>;

/**
 * Per-plan lookup tables. Lives on {@link PlanCtx} only (no module globals).
 * Merge indexes preserve the two existing scan rules:
 * requires lookup walks same-name subschemas; context lookup walks clones
 * that share `transformedSchema`.
 */
export type PlanCaches = {
  mergeIndex?: MergeFieldIndex;
  fetchMemo: WeakMap<EntityFetch, FetchPlanMemo>;
  dependsOn: WeakMap<EntityFetch, WeakMap<EntityFetch, boolean>>;
  reusedResponseNames?: ReadonlySet<string>;
  requestSelections?: WeakMap<SelectionSetNode, RequestSelection[]>;
};

type RequestSelection = {
  subschema: Subschema;
  entityTypeName: string;
  requested: SelectionSetNode;
};

type FetchPlanMemo = {
  flattenPaths?: PathSegment[][];
  pathKeys?: Set<string>;
  requiresDeps?: FieldNode[];
  entityTypeKey?: string | null;
  selectionSetKey?: string;
  selectedFieldNames?: Set<string>;
  mergeKeyResponseNames?: Set<string>;
  nestedPathMergeSafe?: boolean;
  /** Fetches with paths that this one waits for among `among`, found by an earlier stage. */
  producers?: { among: ReadonlySet<EntityFetch>; producers: ReadonlySet<EntityFetch> };
};

type MergeFieldIndex = {
  subschemas: Subschema[];
  byName: Map<string, Subschema[]>;
  bySchema: Map<object, Subschema[]>;
};

type PlanCtxWithCaches = PlanCtx & { planCaches?: PlanCaches };

function cachesOf(planCtx: PlanCtx): PlanCaches {
  const ctx = planCtx as PlanCtxWithCaches;
  if (!ctx.planCaches) {
    ctx.planCaches = {
      fetchMemo: new WeakMap(),
      dependsOn: new WeakMap(),
    };
  }
  return ctx.planCaches;
}

function fetchMemo(planCtx: PlanCtx, fetch: EntityFetch): FetchPlanMemo {
  const caches = cachesOf(planCtx);
  let memo = caches.fetchMemo.get(fetch);
  if (!memo) {
    memo = {};
    caches.fetchMemo.set(fetch, memo);
  }
  return memo;
}

function qualifiesMergeField(field: MergedFieldConfig | undefined): boolean {
  return !!(field?.selectionSet || field?.computed || field?.contextArguments?.length);
}

function buildMergeIndex(stitchingInfo: StitchingInfo): MergeFieldIndex {
  const subschemas: Subschema[] = [];
  const byName = new Map<string, Subschema[]>();
  const bySchema = new Map<object, Subschema[]>();
  for (const subschema of stitchingInfo.subschemaMap.values()) {
    subschemas.push(subschema);
    if (subschema.name) {
      let named = byName.get(subschema.name);
      if (!named) {
        named = [];
        byName.set(subschema.name, named);
      }
      named.push(subschema);
    }
    const schemaKey = subschema.transformedSchema as object;
    let clones = bySchema.get(schemaKey);
    if (!clones) {
      clones = [];
      bySchema.set(schemaKey, clones);
    }
    clones.push(subschema);
  }
  return { subschemas, byName, bySchema };
}

function mergeIndexOf(planCtx: PlanCtx): MergeFieldIndex {
  const caches = cachesOf(planCtx);
  if (!caches.mergeIndex) {
    caches.mergeIndex = buildMergeIndex(planCtx.stitchingInfo);
  }
  return caches.mergeIndex;
}

/** Same-name merge field lookup used by @requires planning. */
export function findRequiresMergeFieldConfig(
  planCtx: PlanCtx,
  subschema: Subschema,
  typeName: string,
  fieldName: string,
): MergedFieldConfig | undefined {
  const direct = subschema.merge?.[typeName]?.fields?.[fieldName];
  if (qualifiesMergeField(direct)) {
    return direct;
  }
  const index = mergeIndexOf(planCtx);
  // Unnamed subschemas still scan every map entry, matching the old loop.
  const peers = subschema.name ? (index.byName.get(subschema.name) ?? []) : index.subschemas;
  for (const peer of peers) {
    const field = peer.merge?.[typeName]?.fields?.[fieldName];
    if (qualifiesMergeField(field)) {
      return field;
    }
  }
  return direct;
}

/** Shared-schema clone lookup used by `@fromContext` planning. */
export function findContextMergeFieldConfig(
  planCtx: PlanCtx,
  subschema: Subschema,
  typeName: string,
  fieldName: string,
): MergedFieldConfig | undefined {
  const direct = subschema.merge?.[typeName]?.fields?.[fieldName];
  if (qualifiesMergeField(direct)) {
    return direct;
  }
  const clones = mergeIndexOf(planCtx).bySchema.get(subschema.transformedSchema as object) ?? [];
  for (const other of clones) {
    if (other === subschema) {
      continue;
    }
    const fields = other.merge?.[typeName]?.fields?.[fieldName];
    if (qualifiesMergeField(fields)) {
      return fields;
    }
  }
  return direct;
}

export function memoFetchFlattenPaths(
  planCtx: PlanCtx,
  fetch: EntityFetch,
  compute: () => PathSegment[][],
): PathSegment[][] {
  const memo = fetchMemo(planCtx, fetch);
  if (!memo.flattenPaths) {
    memo.flattenPaths = compute();
  }
  return memo.flattenPaths;
}

export function memoFetchPathKeys(
  planCtx: PlanCtx,
  fetch: EntityFetch,
  paths: PathSegment[][],
): Set<string> {
  const memo = fetchMemo(planCtx, fetch);
  if (!memo.pathKeys) {
    memo.pathKeys = new Set(paths.map(path => path.join('\0')));
  }
  return memo.pathKeys;
}

export function memoRequiresDeps(
  planCtx: PlanCtx,
  fetch: EntityFetch,
  compute: () => FieldNode[],
): FieldNode[] {
  const memo = fetchMemo(planCtx, fetch);
  if (!memo.requiresDeps) {
    memo.requiresDeps = compute();
  }
  return memo.requiresDeps;
}

export function memoEntityTypeKey(
  planCtx: PlanCtx,
  fetch: EntityFetch,
  compute: () => string | null,
): string | null {
  const memo = fetchMemo(planCtx, fetch);
  if (memo.entityTypeKey === undefined) {
    memo.entityTypeKey = compute();
  }
  return memo.entityTypeKey;
}

export function memoSelectionSetKey(
  planCtx: PlanCtx,
  fetch: EntityFetch,
  compute: () => string,
): string {
  const memo = fetchMemo(planCtx, fetch);
  if (memo.selectionSetKey === undefined) {
    memo.selectionSetKey = compute();
  }
  return memo.selectionSetKey;
}

export function memoNestedPathMergeSafe(
  planCtx: PlanCtx,
  fetch: EntityFetch,
  compute: () => boolean,
): boolean {
  const memo = fetchMemo(planCtx, fetch);
  if (memo.nestedPathMergeSafe === undefined) {
    memo.nestedPathMergeSafe = compute();
  }
  return memo.nestedPathMergeSafe;
}

export function memoSelectedFieldNames(
  planCtx: PlanCtx,
  fetch: EntityFetch,
  compute: () => Set<string>,
): Set<string> {
  const memo = fetchMemo(planCtx, fetch);
  if (memo.selectedFieldNames === undefined) {
    memo.selectedFieldNames = compute();
  }
  return memo.selectedFieldNames;
}

export function memoReusedResponseNames(
  planCtx: PlanCtx,
  compute: () => ReadonlySet<string>,
): ReadonlySet<string> {
  return (cachesOf(planCtx).reusedResponseNames ??= compute());
}

/** Keyed by the planned selection, which stays the same object when a fetch is copied. */
export function memoRequestSelection(
  planCtx: PlanCtx,
  selectionSet: SelectionSetNode,
  subschema: Subschema,
  entityTypeName: string,
  compute: () => SelectionSetNode,
): SelectionSetNode {
  const requestSelections = (cachesOf(planCtx).requestSelections ??= new WeakMap());
  let entries = requestSelections.get(selectionSet);
  if (!entries) {
    entries = [];
    requestSelections.set(selectionSet, entries);
  }
  let entry = entries.find(e => e.subschema === subschema && e.entityTypeName === entityTypeName);
  if (!entry) {
    entry = { subschema, entityTypeName, requested: compute() };
    entries.push(entry);
  }
  return entry.requested;
}

export function knownRequestSelection(
  planCtx: PlanCtx,
  selectionSet: SelectionSetNode,
  subschema: Subschema,
  entityTypeName: string,
): SelectionSetNode | undefined {
  const entries = cachesOf(planCtx).requestSelections?.get(selectionSet);
  return entries?.find(e => e.subschema === subschema && e.entityTypeName === entityTypeName)
    ?.requested;
}

export function rememberProducers(
  planCtx: PlanCtx,
  fetch: EntityFetch,
  among: ReadonlySet<EntityFetch>,
  producers: readonly EntityFetch[],
): void {
  fetchMemo(planCtx, fetch).producers = { among, producers: new Set(producers) };
}

export function rememberedProducers(planCtx: PlanCtx, fetch: EntityFetch) {
  return cachesOf(planCtx).fetchMemo.get(fetch)?.producers;
}

export function memoMergeKeyResponseNames(
  planCtx: PlanCtx,
  fetch: EntityFetch,
  compute: () => Set<string>,
): Set<string> {
  const memo = fetchMemo(planCtx, fetch);
  if (memo.mergeKeyResponseNames === undefined) {
    memo.mergeKeyResponseNames = compute();
  }
  return memo.mergeKeyResponseNames;
}

export function memoFetchDependsOn(
  planCtx: PlanCtx,
  later: EntityFetch,
  earlier: EntityFetch,
  compute: () => boolean,
): boolean {
  const caches = cachesOf(planCtx);
  let byEarlier = caches.dependsOn.get(later);
  if (!byEarlier) {
    byEarlier = new WeakMap();
    caches.dependsOn.set(later, byEarlier);
  }
  const cached = byEarlier.get(earlier);
  if (cached !== undefined) {
    return cached;
  }
  const value = compute();
  byEarlier.set(earlier, value);
  return value;
}
