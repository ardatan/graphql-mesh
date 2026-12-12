import {
  getNamedType as getNamedTypeImport,
  isInterfaceType as isInterfaceTypeImport,
  isObjectType as isObjectTypeImport,
  isTypeSubTypeOf as isTypeSubTypeOfImport,
  isUnionType as isUnionTypeImport,
  Kind,
} from 'graphql';
import type { GraphQLFieldMap, GraphQLOutputType, GraphQLSchema, SelectionSetNode } from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { getBatchedMergeEntry as getBatchedMergeEntryImport } from '../mergeEntry.js';
import {
  getRepresentationIdentity as getRepresentationIdentityImport,
  representationIdentity as representationIdentityImport,
} from '../representationIdentity.js';
import { parentWithStitchKeysAsFields as parentWithStitchKeysAsFieldsImport } from '../stitchKeyAlias.js';
import type { BackboneExecutionContext, StitchPlanNode } from '../types.js';

// Capture live ESM bindings once (vitest export-getter tax).
const getNamedType = getNamedTypeImport;
const isInterfaceType = isInterfaceTypeImport;
const isObjectType = isObjectTypeImport;
const isTypeSubTypeOf = isTypeSubTypeOfImport;
const isUnionType = isUnionTypeImport;
const getBatchedMergeEntry = getBatchedMergeEntryImport;
const getRepresentationIdentity = getRepresentationIdentityImport;
const representationIdentity = representationIdentityImport;
const parentWithStitchKeysAsFields = parentWithStitchKeysAsFieldsImport;

/** Sentinel in lean `topKeys`: fragment spread / unknown → keep full snapshot. */
export const ENTITY_REUSE_ALL_TOP_KEYS = '*';

export type EntityReusePlanHint = {
  entityHopCount: number;
  topKeys: Set<string>;
};

export type EntityReusePlanIndex = Map<string, EntityReusePlanHint>;

export function entityReuseIndexKey(subschema: Subschema, entityTypeName: string): string {
  return `${subschema.name ?? ''}\0${entityTypeName}`;
}

function collectTopLevelResponseKeys(selectionSet: SelectionSetNode, into: Set<string>): void {
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value === '__typename') {
        continue;
      }
      into.add(sel.alias?.value ?? sel.name.value);
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      collectTopLevelResponseKeys(sel.selectionSet, into);
    } else if (sel.kind === Kind.FRAGMENT_SPREAD) {
      into.add(ENTITY_REUSE_ALL_TOP_KEYS);
    }
  }
}

/**
 * Walk the stitch plan and record entity Fetch/BatchFetch consumers so
 * remember/seed can skip work when no later hop can reuse a representation,
 * and lean-snapshot only the top-level keys those hops select.
 * Condition both branches are visited (conservative: never under-remember).
 */
export function buildEntityReusePlanIndex(root: StitchPlanNode): EntityReusePlanIndex {
  const index: EntityReusePlanIndex = new Map();
  const add = (
    subschema: Subschema,
    entityTypeName: string,
    selectionSet: SelectionSetNode,
  ): void => {
    const key = entityReuseIndexKey(subschema, entityTypeName);
    let hint = index.get(key);
    if (!hint) {
      hint = { entityHopCount: 0, topKeys: new Set() };
      index.set(key, hint);
    }
    hint.entityHopCount++;
    collectTopLevelResponseKeys(selectionSet, hint.topKeys);
  };
  const visit = (node: StitchPlanNode): void => {
    if (node.kind === 'Fetch') {
      if (node.entityTypeName) {
        add(node.subschema, node.entityTypeName, node.selectionSet);
        // Prefetch seeds the same subschema+type before nested wiring; count it
        // as a second consumer so rememberEntityForReuse keeps the snapshot.
        if (node.prefetchDependsOn?.length && node.prefetchFlattenPaths?.length) {
          add(node.subschema, node.entityTypeName, node.selectionSet);
        }
      }
      if (node.continue) {
        visit(node.continue);
      }
      return;
    }
    if (node.kind === 'BatchFetch') {
      for (const alias of node.aliases) {
        add(node.subschema, alias.entityTypeName, alias.selectionSet);
      }
      if (node.continue) {
        visit(node.continue);
      }
      return;
    }
    if (node.kind === 'Island' || node.kind === 'Subscription') {
      if (node.continue) {
        visit(node.continue);
      }
      return;
    }
    if (node.kind === 'Condition') {
      if (node.ifClause) {
        visit(node.ifClause);
      }
      if (node.elseClause) {
        visit(node.elseClause);
      }
      return;
    }
    if (node.kind === 'Sequence' || node.kind === 'Parallel') {
      for (const child of node.nodes) {
        visit(child);
      }
    }
  };
  visit(root);
  return index;
}

function shouldRememberForPlan(
  ctx: BackboneExecutionContext,
  hopSubschema: Subschema,
  entityTypeName: string,
  source: 'seed' | 'entity',
): boolean {
  const index = ctx.entityReusePlanIndex;
  // Tests / ad-hoc ctx without an index: keep prior always-on remember.
  if (index == null) {
    return true;
  }
  const hint = index.get(entityReuseIndexKey(hopSubschema, entityTypeName));
  if (hint == null) {
    return false;
  }
  // Seed from root/island when at least one entity hop can consume it.
  if (source === 'seed') {
    return hint.entityHopCount >= 1;
  }
  // After an entity hop, only remember when another entity hop for the same
  // subschema+type exists (cross-hop dedupe). Same-batch parents share HTTP.
  return hint.entityHopCount >= 2;
}

export type EntityReuseHopPhase = {
  /** False on the first executed hop for this subschema+type (nothing remembered yet). */
  tryReuse: boolean;
  /** False on the last executed hop (no later consumer). */
  remember: boolean;
};

/**
 * Once per executed entity hop. Pair with {@link undoEntityReuseHop} when a
 * BatchFetch probes reuse then falls through to per-alias Fetch.
 */
export function beginEntityReuseHop(
  ctx: BackboneExecutionContext,
  hopSubschema: Subschema,
  entityTypeName: string,
): EntityReuseHopPhase {
  const index = ctx.entityReusePlanIndex;
  if (index == null) {
    return { tryReuse: true, remember: true };
  }
  const key = entityReuseIndexKey(hopSubschema, entityTypeName);
  const hint = index.get(key);
  if (hint == null || hint.entityHopCount < 1) {
    return { tryReuse: false, remember: false };
  }
  let seen = ctx.entityReuseHopSeen;
  if (seen == null) {
    seen = new Map();
    ctx.entityReuseHopSeen = seen;
  }
  const n = (seen.get(key) ?? 0) + 1;
  seen.set(key, n);
  // tryReuse stays on for the first hop: root/island seed may already have
  // remembered this representation. Remember only when a later hop can read it.
  return {
    tryReuse: true,
    remember: n < hint.entityHopCount,
  };
}

export function undoEntityReuseHop(
  ctx: BackboneExecutionContext,
  hopSubschema: Subschema,
  entityTypeName: string,
): void {
  const seen = ctx.entityReuseHopSeen;
  if (seen == null) {
    return;
  }
  const key = entityReuseIndexKey(hopSubschema, entityTypeName);
  const n = seen.get(key);
  if (n == null) {
    return;
  }
  if (n <= 1) {
    seen.delete(key);
  } else {
    seen.set(key, n - 1);
  }
}

const reuseSelectionInfoCache = new WeakMap<SelectionSetNode, ReuseSelectionInfo>();

export type ReuseSelectionInfo = {
  leafOnly: boolean;
  /** Top-level response keys (excl. __typename); deep nests still listed. */
  topKeys: string[];
  /** True when any selectable field carries arguments (not reuse-safe). */
  hasArguments: boolean;
};

export function selectionHasArguments(selectionSet: SelectionSetNode): boolean {
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.arguments?.length) {
        return true;
      }
      if (sel.selectionSet && selectionHasArguments(sel.selectionSet)) {
        return true;
      }
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      if (selectionHasArguments(sel.selectionSet)) {
        return true;
      }
    }
  }
  return false;
}

export function getReuseSelectionInfo(selectionSet: SelectionSetNode): ReuseSelectionInfo {
  const cached = reuseSelectionInfoCache.get(selectionSet);
  if (cached) {
    return cached;
  }
  let leafOnly = true;
  const topKeys: string[] = [];
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value === '__typename') {
        continue;
      }
      topKeys.push(sel.alias?.value ?? sel.name.value);
      if (sel.selectionSet) {
        leafOnly = false;
      }
    } else {
      // Inline fragments / spreads: not a pure leaf key list.
      leafOnly = false;
    }
  }
  const info: ReuseSelectionInfo = {
    leafOnly,
    topKeys,
    hasArguments: selectionHasArguments(selectionSet),
  };
  reuseSelectionInfoCache.set(selectionSet, info);
  return info;
}

export function leafKeysSatisfied(value: Record<string, any>, keys: readonly string[]): boolean {
  if (!keys.length) {
    return false;
  }
  for (const k of keys) {
    if (value[k] === undefined) {
      return false;
    }
  }
  return true;
}

/**
 * Deep walk: nested trees + matching inline fragments. Fragment spreads → false.
 * Callers should prefer {@link selectionSatisfiedBy} which fast-paths leaves.
 */
export function selectionSatisfiedByDeep(
  value: Record<string, any>,
  selectionSet: SelectionSetNode,
  schema?: GraphQLSchema,
): boolean {
  let sawApplicableSelection = false;
  let sawTypeConditionedFragment = false;
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value === '__typename') {
        continue;
      }
      // Argument-bearing fields are invocation-specific — never treat as reused.
      if (sel.arguments?.length) {
        return false;
      }
      sawApplicableSelection = true;
      const key = sel.alias?.value ?? sel.name.value;
      if (value[key] === undefined) {
        return false;
      }
      if (!sel.selectionSet) {
        continue;
      }
      const child = value[key];
      if (child == null) {
        continue; // null is a complete answer for the nested selection
      }
      if (Array.isArray(child)) {
        for (const item of child) {
          if (
            item != null &&
            typeof item === 'object' &&
            !selectionSatisfiedBy(item, sel.selectionSet, schema)
          ) {
            return false;
          }
        }
      } else if (typeof child === 'object') {
        if (!selectionSatisfiedBy(child, sel.selectionSet, schema)) {
          return false;
        }
      } else {
        return false;
      }
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      if (sel.typeCondition) {
        sawTypeConditionedFragment = true;
        const tn = value.__typename;
        if (tn != null && tn !== sel.typeCondition.name.value) {
          // Concrete runtime that implements an abstract condition still applies
          // (e.g. Book under ... on Node). Unrelated concretes skip; interface
          // __typename (@interfaceObject) is not yet a concrete match.
          const runtime = schema?.getType(tn);
          const condition = schema?.getType(sel.typeCondition.name.value);
          if (
            schema != null &&
            runtime != null &&
            condition != null &&
            isObjectType(runtime) &&
            isTypeSubTypeOf(schema, runtime, condition)
          ) {
            // apply fragment below
          } else if (runtime != null && (isInterfaceType(runtime) || !isObjectType(runtime))) {
            return false;
          } else {
            continue;
          }
        }
      }
      sawApplicableSelection = true;
      if (!selectionSatisfiedBy(value, sel.selectionSet, schema)) {
        return false;
      }
    } else {
      return false;
    }
  }
  // Stub concretes (StubMajor) under a union selection of only
  // `... on MajorSuccess` / `... on MajorError` match no fragment — not
  // satisfied; the merge hop must still run.
  if (sawTypeConditionedFragment && !sawApplicableSelection) {
    return false;
  }
  return true;
}

/**
 * True when `value` already holds every field in `selectionSet`.
 * Leaf-only: O(keys) like pre-nested-reuse. Nested: top-level miss rejects
 * before any deep/list walk (federation TestQuery hot path).
 */
export function selectionSatisfiedBy(
  value: Record<string, any> | null | undefined,
  selectionSet: SelectionSetNode,
  schema?: GraphQLSchema,
): boolean {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const info = getReuseSelectionInfo(selectionSet);
  // Arg-bearing selections are invocation-specific — never reuse from cache.
  if (info.hasArguments) {
    return false;
  }
  if (info.leafOnly) {
    return leafKeysSatisfied(value, info.topKeys);
  }
  // Nested / fragments: cheap reject when any top-level field is missing.
  if (info.topKeys.length && !leafKeysSatisfied(value, info.topKeys)) {
    return false;
  }
  return selectionSatisfiedByDeep(value, selectionSet, schema);
}

/** Copy missing selection fields (incl. nested) from cached entity onto parent. */
export function copySelectionFromCached(
  parent: Record<string, any>,
  cached: Record<string, any>,
  selectionSet: SelectionSetNode,
  schema?: GraphQLSchema,
): void {
  const info = getReuseSelectionInfo(selectionSet);
  if (info.leafOnly) {
    for (const k of info.topKeys) {
      if (parent[k] === undefined && cached[k] !== undefined) {
        parent[k] = cached[k];
      }
    }
    if (cached.__typename != null && parent.__typename == null) {
      parent.__typename = cached.__typename;
    }
    return;
  }
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value === '__typename') {
        if (parent.__typename == null && cached.__typename != null) {
          parent.__typename = cached.__typename;
        }
        continue;
      }
      // Never copy arg-bearing fields from a prior invocation's cache.
      if (sel.arguments?.length) {
        continue;
      }
      const key = sel.alias?.value ?? sel.name.value;
      if (cached[key] === undefined) {
        continue;
      }
      if (sel.selectionSet) {
        if (parent[key] === undefined) {
          parent[key] = cached[key];
          continue;
        }
        const pv = parent[key];
        const cv = cached[key];
        if (
          pv != null &&
          typeof pv === 'object' &&
          !Array.isArray(pv) &&
          cv != null &&
          typeof cv === 'object' &&
          !Array.isArray(cv)
        ) {
          copySelectionFromCached(pv, cv, sel.selectionSet, schema);
        } else if (Array.isArray(pv) && Array.isArray(cv) && pv.length === cv.length) {
          for (let i = 0; i < pv.length; i++) {
            if (
              pv[i] != null &&
              typeof pv[i] === 'object' &&
              cv[i] != null &&
              typeof cv[i] === 'object'
            ) {
              copySelectionFromCached(pv[i], cv[i], sel.selectionSet, schema);
            } else if (pv[i] === undefined && cv[i] !== undefined) {
              pv[i] = cv[i];
            }
          }
        }
      } else if (parent[key] === undefined) {
        parent[key] = cached[key];
      }
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      if (sel.typeCondition) {
        const tn = parent.__typename ?? cached.__typename;
        if (tn != null && tn !== sel.typeCondition.name.value) {
          const runtime = schema?.getType(tn);
          const condition = schema?.getType(sel.typeCondition.name.value);
          if (!(
            schema != null &&
            runtime != null &&
            condition != null &&
            isObjectType(runtime) &&
            isTypeSubTypeOf(schema, runtime, condition)
          )) {
            continue;
          }
        }
      }
      copySelectionFromCached(parent, cached, sel.selectionSet, schema);
    }
  }
}

/**
 * Hash remember/copy for entity reuse. Off for mutations and after errors.
 * Kept on for the direct wire path too: skipping it increases subgraph
 * `_entities` request counts when a later hop needs leaves already fetched
 * for the same representation.
 */
export function entityReuseAllowed(ctx: BackboneExecutionContext): boolean {
  if (ctx.operation.operation === 'mutation') {
    return false;
  }
  // Never copy once the request already has an error (nulls must not be reused).
  if (ctx.errors.length) {
    return false;
  }
  return true;
}

/**
 * Length-prefixed segments: unambiguous with embedded NULs / `::ctx:` inside
 * identity or context, without `JSON.stringify` on the hot remember/reuse path.
 */
export function encodeEntityReuseHash(
  sub: string,
  entityTypeName: string,
  kind: string,
  identity: string,
  contextIdentity?: string | null,
): string {
  const ctx = contextIdentity != null && contextIdentity !== '' ? contextIdentity : '';
  return (
    `${sub.length}:${sub}` +
    `${entityTypeName.length}:${entityTypeName}` +
    `${kind.length}:${kind}` +
    `${identity.length}:${identity}` +
    `${ctx.length}:${ctx}`
  );
}

export function representationHash(
  parent: Record<string, any>,
  hopSubschema: Subschema,
  entityTypeName: string,
  /** Context value tuple identity; required for contextual hops. */
  contextIdentity?: string | null,
): string | null {
  const sub = hopSubschema.name ?? `anon:${entityTypeName}`;
  const hashTuple = (kind: string, identity: string) =>
    encodeEntityReuseHash(sub, entityTypeName, kind, identity, contextIdentity);
  const keyedParent = parentWithStitchKeysAsFields(parent);
  const entry = getBatchedMergeEntry(hopSubschema, entityTypeName);
  if (entry) {
    // Always go through entry.key — a key callback may map parent.sku → {id},
    // so reading parent[learnedField] would collide unrelated entities.
    const key = entry.key(keyedParent);
    if (key == null) {
      return null;
    }
    const cacheKeyFn = entry.dataLoaderOptions?.cacheKeyFn;
    const scalarField = singleScalarKeyField(entry, key, cacheKeyFn);
    if (scalarField != null) {
      return hashTuple('rep', String((key as Record<string, unknown>)[scalarField]));
    }
    // Scope by subgraph + type + key (+ context when contextual).
    return hashTuple('rep', representationIdentity(key, cacheKeyFn));
  }
  // Classic stitching merge (`args` / selectionSet) — hash key fields from
  // selectionSet so we do not invoke user `args()` (call-count sensitive;
  // also may be expensive). Fall back to args() only when no selectionSet.
  const mergeConfig = hopSubschema.merge?.[entityTypeName];
  if (!mergeConfig) {
    return null;
  }
  if (mergeConfig.selectionSet != null) {
    const keyFields: Record<string, any> = {};
    const ss = typeof mergeConfig.selectionSet === 'string' ? mergeConfig.selectionSet : undefined;
    if (typeof ss === 'string') {
      // Split on whitespace and commas so `{ id,region }` and `{ id region }`
      // both yield distinct key fields (not a single `id,region` property).
      for (const part of ss.replace(/[{}]/g, ' ').split(/[\s,]+/)) {
        if (part && part !== '__typename') {
          keyFields[part] = keyedParent[part];
        }
      }
    }
    return hashTuple('keys', getRepresentationIdentity(keyFields));
  }
  if (typeof mergeConfig.args === 'function') {
    try {
      const args = mergeConfig.args(keyedParent);
      if (args == null) {
        return null;
      }
      return hashTuple('args', getRepresentationIdentity(args));
    } catch {
      return null;
    }
  }
  if (typeof mergeConfig.key === 'function') {
    const key = mergeConfig.key(keyedParent);
    if (key == null) {
      return null;
    }
    return hashTuple('key', getRepresentationIdentity(key));
  }
  return null;
}

const mergeKeyFieldNamesBySubschema = new WeakMap<object, Map<string, Set<string>>>();

/** Per-subschema transformed schema + field maps. Plan/execute lookups share one cache. */
const hopSchemaCache = new WeakMap<
  Subschema,
  {
    schema: GraphQLSchema | undefined;
    fieldsByType: Map<string, GraphQLFieldMap<any, any> | null>;
  }
>();

function hopSchemaEntry(hopSubschema: Subschema) {
  let entry = hopSchemaCache.get(hopSubschema);
  if (!entry) {
    entry = {
      schema: hopSubschema.transformedSchema ?? hopSubschema.schema,
      fieldsByType: new Map(),
    };
    hopSchemaCache.set(hopSubschema, entry);
  }
  return entry;
}

function hopEntityFields(
  hopSubschema: Subschema,
  entityTypeName: string,
): GraphQLFieldMap<any, any> | undefined {
  const entry = hopSchemaEntry(hopSubschema);
  const cached = entry.fieldsByType.get(entityTypeName);
  if (cached !== undefined) {
    return cached ?? undefined;
  }
  const type = entry.schema?.getType(entityTypeName);
  const fields =
    type != null && (isObjectType(type) || isInterfaceType(type)) ? type.getFields() : null;
  entry.fieldsByType.set(entityTypeName, fields);
  return fields ?? undefined;
}

/**
 * Optional single-scalar key shortcut. Only used when *this* key is still a
 * single string/number field (+ optional __typename). Never assume the first
 * sample's shape forever — keys may omit optional fields on later calls.
 */
const scalarKeyFieldByEntry = new WeakMap<object, string | null>();

function keyHasOnlyScalarField(key: unknown, field: string): boolean {
  if (key == null || typeof key !== 'object' || Array.isArray(key)) {
    return false;
  }
  const record = key as Record<string, unknown>;
  for (const prop of Object.keys(record)) {
    if (prop === '__typename') {
      continue;
    }
    if (prop !== field) {
      return false;
    }
  }
  const value = record[field];
  return typeof value === 'string' || typeof value === 'number';
}

function detectSingleScalarField(key: unknown): string | null {
  if (key == null || typeof key !== 'object' || Array.isArray(key)) {
    return null;
  }
  let field: string | null = null;
  const record = key as Record<string, unknown>;
  for (const prop of Object.keys(record)) {
    if (prop === '__typename') {
      continue;
    }
    if (field != null) {
      return null;
    }
    const value = record[prop];
    if (typeof value === 'string' || typeof value === 'number') {
      field = prop;
    } else {
      return null;
    }
  }
  return field;
}

function singleScalarKeyField(
  entry: object,
  key: unknown,
  cacheKeyFn: ((key: any) => any) | null | undefined,
): string | null {
  if (cacheKeyFn == null) {
    return null;
  }
  const learned = scalarKeyFieldByEntry.get(entry);
  if (learned === null) {
    return null;
  }
  if (typeof learned === 'string') {
    return keyHasOnlyScalarField(key, learned) ? learned : null;
  }
  const field = detectSingleScalarField(key);
  scalarKeyFieldByEntry.set(entry, field);
  return field;
}

/**
 * Dedupe identity for a batched merge key. Single-scalar shortcuts apply only
 * when this key still matches that shape; otherwise fall back to full identity.
 *
 * Perf: keep the String(scalar) shortcut when `cacheKeyFn` is present. Always
 * calling `cacheKeyFn` (e.g. federation memoized extractors / JSON.stringify)
 * regresses the federation cell. Trade-off: `{id:1}` vs `{id:"1"}` can share
 * an identity under `JSON.stringify` cacheKeyFn — rare vs hot-path cost.
 */
export function batchedKeyIdentity(
  entry: {
    dataLoaderOptions?: { cacheKeyFn?: ((key: any) => any) | null };
  },
  key: unknown,
): string {
  const cacheKeyFn = entry.dataLoaderOptions?.cacheKeyFn;
  const scalarField = singleScalarKeyField(entry, key, cacheKeyFn);
  if (scalarField != null) {
    return String((key as Record<string, unknown>)[scalarField]);
  }
  return representationIdentity(key, cacheKeyFn);
}

/**
 * Merge-key field names for an entity on a hop subschema (selectionSet keys).
 * Always retained in the reuse snapshot even when the field def has args.
 */
export function entityMergeKeyFieldNames(
  hopSubschema: Subschema,
  entityTypeName: string,
): Set<string> {
  let byType = mergeKeyFieldNamesBySubschema.get(hopSubschema);
  if (!byType) {
    byType = new Map();
    mergeKeyFieldNamesBySubschema.set(hopSubschema, byType);
  }
  const cached = byType.get(entityTypeName);
  if (cached) {
    return cached;
  }
  const names = new Set<string>();
  const mergeConfig = hopSubschema.merge?.[entityTypeName];
  if (mergeConfig?.selectionSet != null) {
    const ss = typeof mergeConfig.selectionSet === 'string' ? mergeConfig.selectionSet : undefined;
    if (typeof ss === 'string') {
      for (const part of ss.replace(/[{}]/g, ' ').split(/\s+/)) {
        if (part && part !== '__typename') {
          names.add(part);
        }
      }
    }
  }
  byType.set(entityTypeName, names);
  return names;
}

/**
 * Shallow snapshot for entity reuse. Omits fields whose GraphQL field def on
 * the entity type has arguments — those values are invocation-specific
 * (`quote(currency: USD)` must not seed a later `quote` with a different
 * currency). Keeps `__typename` and merge key fields. When `leanTopKeys` is
 * set (and does not contain {@link ENTITY_REUSE_ALL_TOP_KEYS}), only those
 * top-level response keys are kept plus keys/__typename.
 */
export function snapshotEntityForReuse(
  parent: Record<string, any>,
  hopSubschema: Subschema,
  entityTypeName: string,
  leanTopKeys?: ReadonlySet<string> | null,
): Record<string, any> {
  const fields = hopEntityFields(hopSubschema, entityTypeName);
  if (fields == null) {
    return { ...parent };
  }
  const keyFields = entityMergeKeyFieldNames(hopSubschema, entityTypeName);
  const lean =
    leanTopKeys != null && leanTopKeys.size > 0 && !leanTopKeys.has(ENTITY_REUSE_ALL_TOP_KEYS)
      ? leanTopKeys
      : null;
  // Single pass: copy keepers only (no spread-then-delete).
  const snap: Record<string, any> = Object.create(null);
  for (const key of Object.keys(parent)) {
    if (key === '__typename' || keyFields.has(key)) {
      snap[key] = parent[key];
      continue;
    }
    if (lean != null && !lean.has(key)) {
      continue;
    }
    const fieldDef = fields[key];
    if (fieldDef != null && fieldDef.args.length > 0) {
      continue;
    }
    snap[key] = parent[key];
  }
  return snap;
}

export function rememberEntityForReuse(
  ctx: BackboneExecutionContext,
  hopSubschema: Subschema,
  entityTypeName: string,
  parent: Record<string, any>,
  contextIdentity?: string | null,
  /** `seed` = root/island result; `entity` = after an entity hop (default). */
  source: 'seed' | 'entity' = 'entity',
): void {
  if (!entityReuseAllowed(ctx)) {
    return;
  }
  if (!shouldRememberForPlan(ctx, hopSubschema, entityTypeName, source)) {
    return;
  }
  const hash = representationHash(parent, hopSubschema, entityTypeName, contextIdentity);
  if (!hash) {
    return;
  }
  if (!ctx.entityByRepHash) {
    ctx.entityByRepHash = new Map();
  }
  const leanTopKeys = ctx.entityReusePlanIndex?.get(
    entityReuseIndexKey(hopSubschema, entityTypeName),
  )?.topKeys;
  // Snapshot parent once (arg fields already stripped). Prefer the richer
  // snapshot when the same rep was already seeded (root + later entity hop).
  const snap = snapshotEntityForReuse(parent, hopSubschema, entityTypeName, leanTopKeys);
  const prior = ctx.entityByRepHash.get(hash);
  // `prior` is always a previous snapshot (no arg fields), so merging snap on
  // top matches snapshot({ ...prior, ...parent }) without a second filter pass.
  ctx.entityByRepHash.set(hash, prior ? { ...prior, ...snap } : snap);
}

/**
 * Seed entity-reuse cache from root Query/Mutation field results so later
 * `_entities` hops for the same rep (overlapping IDs across roots vs nested
 * paths) can skip HTTP. Only top-level return objects are seeded — nested
 * foreign stubs in the same payload are incomplete keys from other subgraphs.
 */
export function seedEntityReuseFromRootValue(
  ctx: BackboneExecutionContext,
  hopSubschema: Subschema,
  value: unknown,
  returnType: GraphQLOutputType | undefined,
): void {
  if (!entityReuseAllowed(ctx) || value == null || returnType == null) {
    return;
  }
  const named = getNamedType(returnType);
  if (!isObjectType(named) && !isInterfaceType(named) && !isUnionType(named)) {
    return;
  }
  const items = Array.isArray(value) ? value : [value];
  for (const item of items) {
    if (item == null || typeof item !== 'object' || Array.isArray(item)) {
      continue;
    }
    const record = item as Record<string, any>;
    const typeName =
      typeof record.__typename === 'string'
        ? record.__typename
        : isObjectType(named)
          ? named.name
          : undefined;
    if (!typeName) {
      continue;
    }
    // representationHash no-ops when this subschema does not merge `typeName`.
    rememberEntityForReuse(ctx, hopSubschema, typeName, record, undefined, 'seed');
  }
}

/**
 * Copy reused fields onto parent when a prior hop already produced the same
 * representation with the needed leaves. Returns true when parent is complete.
 */
export function tryReuseEntityIntoParent(
  ctx: BackboneExecutionContext,
  hopSubschema: Subschema,
  entityTypeName: string,
  parent: Record<string, any>,
  selectionSet: SelectionSetNode,
  contextIdentity?: string | null,
): boolean {
  const hasContextIdentity = contextIdentity != null && contextIdentity !== '';
  if (!entityReuseAllowed(ctx) || !ctx.entityByRepHash?.size) {
    // Fall back: parent already has the needed selection from an earlier merge.
    // Contextual hops must not reuse on presence alone — a prior hop may have
    // written the same leaves under a different context identity.
    if (hasContextIdentity) {
      return false;
    }
    return selectionSatisfiedBy(parent, selectionSet, ctx.schema);
  }
  // Presence shortcut is only safe without a context identity. Contextual
  // reuse must match the stored representation under the same group key.
  if (!hasContextIdentity && selectionSatisfiedBy(parent, selectionSet, ctx.schema)) {
    return true;
  }
  const hash = representationHash(parent, hopSubschema, entityTypeName, contextIdentity);
  if (!hash) {
    return false;
  }
  const cached = ctx.entityByRepHash.get(hash);
  if (!cached || !selectionSatisfiedBy(cached, selectionSet, ctx.schema)) {
    return false;
  }
  // Cached already satisfied the selection — copy is sufficient (no re-walk).
  copySelectionFromCached(parent, cached, selectionSet, ctx.schema);
  return true;
}
