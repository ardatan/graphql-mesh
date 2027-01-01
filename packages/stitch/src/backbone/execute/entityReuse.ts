import {
  getNamedType as getNamedTypeImport,
  isInterfaceType as isInterfaceTypeImport,
  isObjectType as isObjectTypeImport,
  isUnionType as isUnionTypeImport,
} from 'graphql';
import type { GraphQLFieldMap, GraphQLOutputType, GraphQLSchema, SelectionSetNode } from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { getBatchedMergeEntry as getBatchedMergeEntryImport } from '../mergeEntry.js';
import {
  getRepresentationIdentity as getRepresentationIdentityImport,
  representationIdentity as representationIdentityImport,
} from '../representationIdentity.js';
import { parentWithStitchKeysAsFields as parentWithStitchKeysAsFieldsImport } from '../stitchKeyAlias.js';
import type { BackboneExecutionContext, StitchReuseSelection } from '../types.js';
import {
  copyReuseSelection as copyReuseSelectionImport,
  reuseSelectionSatisfiedBy as reuseSelectionSatisfiedByImport,
} from './reuseSelection.js';

// Capture live ESM bindings once (vitest export-getter tax).
const getNamedType = getNamedTypeImport;
const isInterfaceType = isInterfaceTypeImport;
const isObjectType = isObjectTypeImport;
const isUnionType = isUnionTypeImport;
const getBatchedMergeEntry = getBatchedMergeEntryImport;
const getRepresentationIdentity = getRepresentationIdentityImport;
const representationIdentity = representationIdentityImport;
const parentWithStitchKeysAsFields = parentWithStitchKeysAsFieldsImport;
const copyReuseSelection = copyReuseSelectionImport;
const reuseSelectionSatisfiedBy = reuseSelectionSatisfiedByImport;

/** Sentinel in lean `topKeys`: fragment spread / unknown → keep full snapshot. */
export const ENTITY_REUSE_ALL_TOP_KEYS = '*';

export type EntityReusePlanHint = {
  entityNodeCount: number;
  topKeys: Set<string>;
};

export type EntityReusePlanIndex = Map<string, EntityReusePlanHint>;

export function entityReuseIndexKey(subschema: Subschema, entityTypeName: string): string {
  return `${subschema.name ?? ''}\0${entityTypeName}`;
}

function shouldRememberForPlan(
  ctx: BackboneExecutionContext,
  nodeSubschema: Subschema,
  entityTypeName: string,
  source: 'seed' | 'entity',
): boolean {
  const index = ctx.entityReusePlanIndex;
  // Tests / ad-hoc ctx without an index: keep prior always-on remember.
  if (index == null) {
    return true;
  }
  const hint = index.get(entityReuseIndexKey(nodeSubschema, entityTypeName));
  if (hint == null) {
    return false;
  }
  // Seed from root/island when at least one entity node can consume it.
  if (source === 'seed') {
    return hint.entityNodeCount >= 1;
  }
  // After an entity node, only remember when another entity node for the same
  // subschema+type exists (cross-node dedupe). Same-batch parents share HTTP.
  return hint.entityNodeCount >= 2;
}

export type EntityReuseNodePhase = {
  /** False on the first executed node for this subschema+type (nothing remembered yet). */
  tryReuse: boolean;
  /** False on the last executed node (no later consumer). */
  remember: boolean;
};

/**
 * Once per executed entity node. Pair with {@link undoEntityReuseNode} when a
 * BatchFetch probes reuse then falls through to per-alias Fetch.
 */
export function beginEntityReuseNode(
  ctx: BackboneExecutionContext,
  nodeSubschema: Subschema,
  entityTypeName: string,
): EntityReuseNodePhase {
  const index = ctx.entityReusePlanIndex;
  if (index == null) {
    return { tryReuse: true, remember: true };
  }
  const key = entityReuseIndexKey(nodeSubschema, entityTypeName);
  const hint = index.get(key);
  if (hint == null || hint.entityNodeCount < 1) {
    return { tryReuse: false, remember: false };
  }
  let seen = ctx.entityReuseNodeSeen;
  if (seen == null) {
    seen = new Map();
    ctx.entityReuseNodeSeen = seen;
  }
  const n = (seen.get(key) ?? 0) + 1;
  seen.set(key, n);
  // tryReuse stays on for the first node: root/island seed may already have
  // remembered this representation. Remember only when a later node can read it.
  return {
    tryReuse: true,
    remember: n < hint.entityNodeCount,
  };
}

export function undoEntityReuseNode(
  ctx: BackboneExecutionContext,
  nodeSubschema: Subschema,
  entityTypeName: string,
): void {
  const seen = ctx.entityReuseNodeSeen;
  if (seen == null) {
    return;
  }
  const key = entityReuseIndexKey(nodeSubschema, entityTypeName);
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

/** True when any plan hint can remember across entity nodes (count >= 2). */
export function planCanCrossEntityReuse(index: EntityReusePlanIndex | null | undefined): boolean {
  if (index == null) {
    // Ad-hoc / tests without an index: keep prior always-on behavior.
    return true;
  }
  for (const hint of index.values()) {
    if (hint.entityNodeCount >= 2) {
      return true;
    }
  }
  return false;
}

/**
 * Hash remember/copy for entity reuse. Off for mutations and after errors.
 * Kept on for the direct wire path too: skipping it increases subgraph
 * `_entities` request counts when a later node needs leaves already fetched
 * for the same representation. Lean wire plans with no cross-node consumer
 * skip the store entirely ({@link BackboneExecutionContext.leanWire}).
 */
export function entityReuseAllowed(ctx: BackboneExecutionContext): boolean {
  if (ctx.operation.operation === 'mutation') {
    return false;
  }
  // Never copy once the request already has an error (nulls must not be reused).
  if (ctx.errors.length) {
    return false;
  }
  // Lean wire still allows presence tryReuse (provides-on-interface). Hash
  // remember/seed is skipped separately in rememberEntityForReuse when lean.
  return true;
}

/**
 * Nested entity-reuse store. WeakMap by subschema object avoids encoding the
 * subgraph name into every leaf key; `size` supports the empty short-circuit.
 */
export type EntityReuseStore = {
  size: number;
  bySub: WeakMap<Subschema, Map<string, Map<string, Record<string, any>>>>;
};

export function createEntityReuseStore(): EntityReuseStore {
  return { size: 0, bySub: new WeakMap() };
}

/**
 * Length-prefixed leaf (kind + identity + context). Bucketed by subschema
 * WeakMap + type name in {@link EntityReuseStore}.
 */
export function encodeEntityReuseLeaf(
  kind: string,
  identity: string,
  contextIdentity?: string | null,
): string {
  const ctx = contextIdentity != null && contextIdentity !== '' ? contextIdentity : '';
  return `${kind.length}:${kind}` + `${identity.length}:${identity}` + `${ctx.length}:${ctx}`;
}

/**
 * Length-prefixed segments: unambiguous with embedded NULs / `::ctx:` inside
 * identity or context, without `JSON.stringify` on the hot remember/reuse path.
 * Kept for tests and within-node parent grouping (full flat key).
 */
export function encodeEntityReuseHash(
  sub: string,
  entityTypeName: string,
  kind: string,
  identity: string,
  contextIdentity?: string | null,
): string {
  return (
    `${sub.length}:${sub}` +
    `${entityTypeName.length}:${entityTypeName}` +
    encodeEntityReuseLeaf(kind, identity, contextIdentity)
  );
}

export type RepresentationKeyParts = { kind: string; identity: string };

/**
 * Merge-key identity parts for an entity parent on a node subschema.
 * Prefer this over reading `id`/`upc` alone: key callbacks may rename fields
 * (`sku` → `{id}`), and composite keys need the full representation.
 */
export function representationKeyParts(
  parent: Record<string, any>,
  nodeSubschema: Subschema,
  entityTypeName: string,
  remaps?: Record<string, string>,
): RepresentationKeyParts | null {
  const keyedParent = parentWithStitchKeysAsFields(parent, remaps);
  const entry = getBatchedMergeEntry(nodeSubschema, entityTypeName);
  if (entry) {
    // Always go through entry.key — a key callback may map parent.sku → {id},
    // so reading parent[learnedField] would collide unrelated entities.
    // Incomplete producers / rejecting callbacks must be a reuse miss, not a
    // thrown error that aborts a valid destination parent lookup.
    let key: any;
    try {
      key = entry.key(keyedParent);
      if (key == null) {
        return null;
      }
      const cacheKeyFn = entry.dataLoaderOptions?.cacheKeyFn;
      const scalarField = singleScalarKeyField(entry, key, cacheKeyFn);
      if (scalarField != null) {
        // Always use representationIdentity so number `1` and string `"1"` stay
        // distinct even without cacheKeyFn (typed compact encoding). Do not
        // String(scalar) here — that collapsed types and let plan-source reuse
        // copy across distinct destination identities. batchedKeyIdentity may
        // still String(scalar) for hot-path batch dedupe only.
        return { kind: 'rep', identity: representationIdentity(key, cacheKeyFn) };
      }
      // Scope by subgraph + type + key (+ context when contextual). Keep
      // representationIdentity inside the try so a rejecting cacheKeyFn is a
      // reuse miss rather than aborting the destination lookup.
      return { kind: 'rep', identity: representationIdentity(key, cacheKeyFn) };
    } catch {
      return null;
    }
  }
  // Classic stitching merge (`args` / selectionSet) — hash key fields from
  // selectionSet so we do not invoke user `args()` (call-count sensitive;
  // also may be expensive). Fall back to args() only when no selectionSet.
  const mergeConfig = nodeSubschema.merge?.[entityTypeName];
  if (!mergeConfig) {
    return null;
  }
  if (mergeConfig.selectionSet != null) {
    const keyFields: Record<string, any> = {};
    const ss = typeof mergeConfig.selectionSet === 'string' ? mergeConfig.selectionSet : undefined;
    if (typeof ss === 'string') {
      // Aliased selections (`{ alias: sku }`) cannot be tokenized safely as
      // property names — decline identity rather than collapsing all parents.
      if (ss.includes(':')) {
        return null;
      }
      // Split on whitespace and commas so `{ id,region }` and `{ id region }`
      // both yield distinct key fields (not a single `id,region` property).
      for (const part of ss.replace(/[{}]/g, ' ').split(/[\s,]+/)) {
        if (part && part !== '__typename') {
          keyFields[part] = keyedParent[part];
        }
      }
    }
    return { kind: 'keys', identity: getRepresentationIdentity(keyFields) };
  }
  if (typeof mergeConfig.args === 'function') {
    try {
      const args = mergeConfig.args(keyedParent);
      if (args == null) {
        return null;
      }
      return { kind: 'args', identity: getRepresentationIdentity(args) };
    } catch {
      return null;
    }
  }
  if (typeof mergeConfig.key === 'function') {
    try {
      const key = mergeConfig.key(keyedParent);
      if (key == null) {
        return null;
      }
      return { kind: 'key', identity: getRepresentationIdentity(key) };
    } catch {
      return null;
    }
  }
  return null;
}

/** Flat hash for tests / same-node parent grouping. */
export function representationHash(
  parent: Record<string, any>,
  nodeSubschema: Subschema,
  entityTypeName: string,
  /** Context value tuple identity; required for contextual nodes. */
  contextIdentity?: string | null,
  remaps?: Record<string, string>,
): string | null {
  const parts = representationKeyParts(parent, nodeSubschema, entityTypeName, remaps);
  if (parts == null) {
    return null;
  }
  const sub = nodeSubschema.name ?? `anon:${entityTypeName}`;
  return encodeEntityReuseHash(sub, entityTypeName, parts.kind, parts.identity, contextIdentity);
}

function representationLeaf(
  parent: Record<string, any>,
  nodeSubschema: Subschema,
  entityTypeName: string,
  contextIdentity?: string | null,
  remaps?: Record<string, string>,
): string | null {
  const parts = representationKeyParts(parent, nodeSubschema, entityTypeName, remaps);
  if (parts == null) {
    return null;
  }
  return encodeEntityReuseLeaf(parts.kind, parts.identity, contextIdentity);
}

const mergeKeyFieldNamesBySubschema = new WeakMap<object, Map<string, Set<string>>>();

/** Per-subschema transformed schema + field maps. Plan/execute lookups share one cache. */
const nodeSchemaCache = new WeakMap<
  Subschema,
  {
    schema: GraphQLSchema | undefined;
    fieldsByType: Map<string, GraphQLFieldMap<any, any> | null>;
  }
>();

function nodeSchemaEntry(nodeSubschema: Subschema) {
  let entry = nodeSchemaCache.get(nodeSubschema);
  if (!entry) {
    entry = {
      schema: nodeSubschema.transformedSchema ?? nodeSubschema.schema,
      fieldsByType: new Map(),
    };
    nodeSchemaCache.set(nodeSubschema, entry);
  }
  return entry;
}

function nodeEntityFields(
  nodeSubschema: Subschema,
  entityTypeName: string,
): GraphQLFieldMap<any, any> | undefined {
  const entry = nodeSchemaEntry(nodeSubschema);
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

function isSelectionNameStart(code: number): boolean {
  return code === 95 || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isSelectionNameChar(code: number): boolean {
  return isSelectionNameStart(code) || (code >= 48 && code <= 57);
}

/** Response names selected by a merge `selectionSet` string, without `__typename`. */
export function mergeSelectionResponseNames(selectionSet: string): string[] {
  // An alias is the response name the key is stored under. Walk the string once
  // so a long run of `(` cannot make argument stripping backtrack.
  const names: string[] = [];
  const n = selectionSet.length;
  let i = 0;

  const skipIgnored = (): void => {
    while (i < n) {
      const code = selectionSet.charCodeAt(i);
      if (
        code === 9 ||
        code === 10 ||
        code === 13 ||
        code === 32 ||
        code === 44 ||
        code === 123 ||
        code === 125 ||
        code === 0xfeff
      ) {
        i++;
        continue;
      }
      if (code === 35) {
        i++;
        while (i < n) {
          const comment = selectionSet.charCodeAt(i);
          if (comment === 10 || comment === 13) {
            break;
          }
          i++;
        }
        continue;
      }
      break;
    }
  };

  const readName = (): string | undefined => {
    if (i >= n || !isSelectionNameStart(selectionSet.charCodeAt(i))) {
      return undefined;
    }
    const start = i;
    i++;
    while (i < n && isSelectionNameChar(selectionSet.charCodeAt(i))) {
      i++;
    }
    return selectionSet.slice(start, i);
  };

  const skipString = (): void => {
    if (
      selectionSet.charCodeAt(i) === 34 &&
      selectionSet.charCodeAt(i + 1) === 34 &&
      selectionSet.charCodeAt(i + 2) === 34
    ) {
      i += 3;
      while (i < n) {
        // `\"""` is an escaped quote, not the end of the block string.
        if (
          selectionSet.charCodeAt(i) === 92 &&
          selectionSet.charCodeAt(i + 1) === 34 &&
          selectionSet.charCodeAt(i + 2) === 34 &&
          selectionSet.charCodeAt(i + 3) === 34
        ) {
          i += 4;
          continue;
        }
        if (
          selectionSet.charCodeAt(i) === 34 &&
          selectionSet.charCodeAt(i + 1) === 34 &&
          selectionSet.charCodeAt(i + 2) === 34
        ) {
          i += 3;
          return;
        }
        i++;
      }
      return;
    }
    i++;
    while (i < n) {
      const code = selectionSet.charCodeAt(i);
      if (code === 92) {
        i += 2;
        continue;
      }
      i++;
      if (code === 34) {
        return;
      }
    }
  };

  const skipGroup = (open: number, close: number): void => {
    let depth = 0;
    while (i < n) {
      const code = selectionSet.charCodeAt(i);
      if (code === 34) {
        skipString();
        continue;
      }
      if (code === 35) {
        i++;
        while (i < n) {
          const comment = selectionSet.charCodeAt(i);
          if (comment === 10 || comment === 13) {
            break;
          }
          i++;
        }
        continue;
      }
      if (code === open) {
        depth++;
        i++;
        continue;
      }
      if (code === close) {
        depth--;
        i++;
        if (depth <= 0) {
          return;
        }
        continue;
      }
      i++;
    }
  };

  while (i < n) {
    skipIgnored();
    if (i >= n) {
      break;
    }
    if (selectionSet.charCodeAt(i) === 64) {
      i++;
      skipIgnored();
      readName();
      skipIgnored();
      if (i < n && selectionSet.charCodeAt(i) === 40) {
        skipGroup(40, 41);
      }
      continue;
    }
    const name = readName();
    if (name == null) {
      i++;
      continue;
    }
    skipIgnored();
    const responseName = name;
    if (i < n && selectionSet.charCodeAt(i) === 58) {
      i++;
      skipIgnored();
      readName();
      skipIgnored();
    }
    if (i < n && selectionSet.charCodeAt(i) === 40) {
      skipGroup(40, 41);
    }
    if (responseName !== '__typename') {
      names.push(responseName);
    }
  }
  return names;
}

/**
 * Root response names of a merge `selectionSet`. Nested field names and aliases
 * stay out: `locateRootFieldErrors` compares top-level client response names.
 */
export function mergeSelectionRootResponseNames(selectionSet: string): string[] {
  const names: string[] = [];
  const n = selectionSet.length;
  let i = 0;

  const skipTrivia = (): void => {
    while (i < n) {
      const code = selectionSet.charCodeAt(i);
      if (
        code === 9 ||
        code === 10 ||
        code === 13 ||
        code === 32 ||
        code === 44 ||
        code === 0xfeff
      ) {
        i++;
        continue;
      }
      if (code === 35) {
        i++;
        while (i < n) {
          const comment = selectionSet.charCodeAt(i);
          if (comment === 10 || comment === 13) {
            break;
          }
          i++;
        }
        continue;
      }
      break;
    }
  };

  const readName = (): string | undefined => {
    if (i >= n || !isSelectionNameStart(selectionSet.charCodeAt(i))) {
      return undefined;
    }
    const start = i;
    i++;
    while (i < n && isSelectionNameChar(selectionSet.charCodeAt(i))) {
      i++;
    }
    return selectionSet.slice(start, i);
  };

  const skipString = (): void => {
    if (
      selectionSet.charCodeAt(i) === 34 &&
      selectionSet.charCodeAt(i + 1) === 34 &&
      selectionSet.charCodeAt(i + 2) === 34
    ) {
      i += 3;
      while (i < n) {
        // `\"""` is an escaped quote, not the end of the block string.
        if (
          selectionSet.charCodeAt(i) === 92 &&
          selectionSet.charCodeAt(i + 1) === 34 &&
          selectionSet.charCodeAt(i + 2) === 34 &&
          selectionSet.charCodeAt(i + 3) === 34
        ) {
          i += 4;
          continue;
        }
        if (
          selectionSet.charCodeAt(i) === 34 &&
          selectionSet.charCodeAt(i + 1) === 34 &&
          selectionSet.charCodeAt(i + 2) === 34
        ) {
          i += 3;
          return;
        }
        i++;
      }
      return;
    }
    i++;
    while (i < n) {
      const code = selectionSet.charCodeAt(i);
      if (code === 92) {
        i += 2;
        continue;
      }
      i++;
      if (code === 34) {
        return;
      }
    }
  };

  const skipGroup = (open: number, close: number): void => {
    let depth = 0;
    while (i < n) {
      const code = selectionSet.charCodeAt(i);
      if (code === 34) {
        skipString();
        continue;
      }
      if (code === 35) {
        i++;
        while (i < n) {
          const comment = selectionSet.charCodeAt(i);
          if (comment === 10 || comment === 13) {
            break;
          }
          i++;
        }
        continue;
      }
      if (code === open) {
        depth++;
        i++;
        continue;
      }
      if (code === close) {
        depth--;
        i++;
        if (depth <= 0) {
          return;
        }
        continue;
      }
      i++;
    }
  };

  const skipDirective = (): void => {
    if (i < n && selectionSet.charCodeAt(i) === 64) {
      i++;
      skipTrivia();
      readName();
      skipTrivia();
      if (i < n && selectionSet.charCodeAt(i) === 40) {
        skipGroup(40, 41);
      }
    }
  };

  const readRoot = (stopAtBrace: boolean): void => {
    while (i < n) {
      skipTrivia();
      if (i >= n) {
        return;
      }
      const code = selectionSet.charCodeAt(i);
      if (code === 125) {
        if (stopAtBrace) {
          i++;
        }
        return;
      }
      if (code === 123) {
        i++;
        readRoot(true);
        continue;
      }
      if (code === 64) {
        skipDirective();
        continue;
      }
      if (
        code === 46 &&
        selectionSet.charCodeAt(i + 1) === 46 &&
        selectionSet.charCodeAt(i + 2) === 46
      ) {
        i += 3;
        skipTrivia();
        const spread = readName();
        skipTrivia();
        if (spread === 'on') {
          skipTrivia();
          readName();
          skipTrivia();
        }
        for (;;) {
          skipTrivia();
          if (i >= n || selectionSet.charCodeAt(i) !== 64) {
            break;
          }
          skipDirective();
        }
        if (i < n && selectionSet.charCodeAt(i) === 123) {
          i++;
          readRoot(true);
        }
        continue;
      }
      const name = readName();
      if (name == null) {
        i++;
        continue;
      }
      skipTrivia();
      const responseName = name;
      if (i < n && selectionSet.charCodeAt(i) === 58) {
        i++;
        skipTrivia();
        readName();
        skipTrivia();
      }
      if (i < n && selectionSet.charCodeAt(i) === 40) {
        skipGroup(40, 41);
        skipTrivia();
      }
      for (;;) {
        skipTrivia();
        if (i >= n || selectionSet.charCodeAt(i) !== 64) {
          break;
        }
        skipDirective();
      }
      if (responseName !== '__typename') {
        names.push(responseName);
      }
      if (i < n && selectionSet.charCodeAt(i) === 123) {
        skipGroup(123, 125);
      }
    }
  };

  readRoot(false);
  return names;
}

/**
 * Merge-key field names for an entity on a node subschema (selectionSet keys).
 * Always retained in the reuse snapshot even when the field def has args.
 */
export function entityMergeKeyFieldNames(
  nodeSubschema: Subschema,
  entityTypeName: string,
): Set<string> {
  let byType = mergeKeyFieldNamesBySubschema.get(nodeSubschema);
  if (!byType) {
    byType = new Map();
    mergeKeyFieldNamesBySubschema.set(nodeSubschema, byType);
  }
  const cached = byType.get(entityTypeName);
  if (cached) {
    return cached;
  }
  const names = new Set<string>();
  const mergeConfig = nodeSubschema.merge?.[entityTypeName];
  if (mergeConfig?.selectionSet != null) {
    const ss = typeof mergeConfig.selectionSet === 'string' ? mergeConfig.selectionSet : undefined;
    if (typeof ss === 'string') {
      for (const part of mergeSelectionResponseNames(ss)) {
        names.add(part);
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
  nodeSubschema: Subschema,
  entityTypeName: string,
  leanTopKeys?: ReadonlySet<string> | null,
): Record<string, any> {
  const fields = nodeEntityFields(nodeSubschema, entityTypeName);
  if (fields == null) {
    return { ...parent };
  }
  const keyFields = entityMergeKeyFieldNames(nodeSubschema, entityTypeName);
  const lean =
    leanTopKeys != null && leanTopKeys.size > 0 && !leanTopKeys.has(ENTITY_REUSE_ALL_TOP_KEYS)
      ? leanTopKeys
      : null;
  // Single pass: copy keepers only (no spread-then-delete).
  const snap: Record<string, any> = Object.create(null);
  if (lean != null) {
    // Lean path: only __typename, merge keys, and stamped topKeys — do not walk
    // every parent key (User parents carry accounts leaves + reviews).
    if (Object.prototype.hasOwnProperty.call(parent, '__typename')) {
      snap.__typename = parent.__typename;
    }
    for (const key of keyFields) {
      if (Object.prototype.hasOwnProperty.call(parent, key)) {
        snap[key] = parent[key];
      }
    }
    for (const key of lean) {
      if (key === '__typename' || keyFields.has(key)) {
        continue;
      }
      if (!Object.prototype.hasOwnProperty.call(parent, key)) {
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
  for (const key of Object.keys(parent)) {
    if (key === '__typename' || keyFields.has(key)) {
      snap[key] = parent[key];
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
  nodeSubschema: Subschema,
  entityTypeName: string,
  parent: Record<string, any>,
  contextIdentity?: string | null,
  /** `seed` = root/island result; `entity` = after an entity node (default). */
  source: 'seed' | 'entity' = 'entity',
  /** Prefetch must seed hash even on leanWire so nested tryReuse skips HTTP. */
  force?: boolean,
): void {
  if (!entityReuseAllowed(ctx)) {
    return;
  }
  // reuseFrom-only plans skip the hash store (`leanSkipHashRemember`).
  // Presence tryReuse stays on. Prefetch force-seed still writes (`force`).
  if (ctx.leanSkipHashRemember === true && force !== true) {
    return;
  }
  // Prefetch force-remember must seed even when the plan hint would skip a
  // normal entity remember (count edge cases); the real node reads this store.
  if (force !== true && !shouldRememberForPlan(ctx, nodeSubschema, entityTypeName, source)) {
    return;
  }
  const leaf = representationLeaf(parent, nodeSubschema, entityTypeName, contextIdentity);
  if (!leaf) {
    return;
  }
  let store = ctx.entityByRepHash;
  if (!store) {
    store = createEntityReuseStore();
    ctx.entityByRepHash = store;
  }
  let byType = store.bySub.get(nodeSubschema);
  if (!byType) {
    byType = new Map();
    store.bySub.set(nodeSubschema, byType);
  }
  let byLeaf = byType.get(entityTypeName);
  if (!byLeaf) {
    byLeaf = new Map();
    byType.set(entityTypeName, byLeaf);
  }
  const leanTopKeys = ctx.entityReusePlanIndex?.get(
    entityReuseIndexKey(nodeSubschema, entityTypeName),
  )?.topKeys;
  // Snapshot parent once (arg fields already stripped). Prefer the richer
  // snapshot when the same rep was already seeded (root + later entity node).
  const snap = snapshotEntityForReuse(parent, nodeSubschema, entityTypeName, leanTopKeys);
  const prior = byLeaf.get(leaf);
  if (prior) {
    // Mutate the stored snapshot in place — tryReuse only reads it.
    for (const key of Object.keys(snap)) {
      prior[key] = snap[key];
    }
  } else {
    byLeaf.set(leaf, snap);
    store.size++;
  }
}

/**
 * Seed entity-reuse cache from root Query/Mutation field results so later
 * `_entities` nodes for the same rep (overlapping IDs across roots vs nested
 * paths) can skip HTTP. Only top-level return objects are seeded — nested
 * foreign stubs in the same payload are incomplete keys from other subgraphs.
 */
export function seedEntityReuseFromRootValue(
  ctx: BackboneExecutionContext,
  nodeSubschema: Subschema,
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
    rememberEntityForReuse(ctx, nodeSubschema, typeName, record, undefined, 'seed');
  }
}

/**
 * Record objects a completed plan node produced so later `reuseFrom` can copy
 * without the hash store.
 */
export function registerReuseProducer(
  ctx: BackboneExecutionContext,
  nodeId: string | undefined,
  objects: ReadonlyArray<Record<string, any>>,
): void {
  if (nodeId == null || !objects.length) {
    return;
  }
  let map = ctx.reuseProducersById;
  if (map == null) {
    map = new Map();
    ctx.reuseProducersById = map;
  }
  let list = map.get(nodeId);
  if (list == null) {
    list = [];
    map.set(nodeId, list);
  }
  for (const obj of objects) {
    list.push(obj);
  }
}

/**
 * Cached: merge selection is a single top-level key field (no args). Used only
 * as a cheap prefilter before {@link representationKeyParts} — never as the
 * sole identity check (key callbacks / stamped keys can disagree with raw
 * parent[field]).
 */
const singleKeyFieldBySubschema = new WeakMap<Subschema, Map<string, string | null>>();

function singleKeyFieldFromMerge(nodeSubschema: Subschema, entityTypeName: string): string | null {
  let byType = singleKeyFieldBySubschema.get(nodeSubschema);
  if (byType == null) {
    byType = new Map();
    singleKeyFieldBySubschema.set(nodeSubschema, byType);
  }
  if (byType.has(entityTypeName)) {
    return byType.get(entityTypeName)!;
  }
  let result: string | null = null;
  const mergeConfig = nodeSubschema.merge?.[entityTypeName];
  const entryPoints = (
    mergeConfig as { entryPoints?: Array<{ selectionSet?: unknown }> } | undefined
  )?.entryPoints;
  // Multi-key entryPoints need full representation identity (and plan-source
  // reuse declines entirely — see tryReuseFromPlanSources).
  if (entryPoints != null && entryPoints.length > 1) {
    byType.set(entityTypeName, null);
    return null;
  }
  const raw = mergeConfig?.selectionSet ?? entryPoints?.[0]?.selectionSet;
  if (typeof raw === 'string') {
    const fields: string[] = [];
    for (const part of raw.replace(/[{}]/g, ' ').split(/[\s,]+/)) {
      if (part && part !== '__typename') {
        fields.push(part);
      }
    }
    // Reject composites and keyed fields with args (`sku(region:…)`).
    if (fields.length === 1 && fields[0] && /^[A-Za-z_][A-Za-z0-9_]*$/.test(fields[0])) {
      result = fields[0];
    }
  } else if (
    raw != null &&
    typeof raw === 'object' &&
    (raw as { kind?: string }).kind === 'SelectionSet'
  ) {
    const fields: string[] = [];
    for (const sel of (
      raw as {
        selections: Array<{
          kind: string;
          name?: { value: string };
          alias?: { value: string };
          arguments?: readonly unknown[];
        }>;
      }
    ).selections) {
      if (sel.kind === 'Field' && sel.name && sel.name.value !== '__typename') {
        // Field args mean the key is not a plain parent[field] read.
        if (sel.arguments != null && sel.arguments.length > 0) {
          byType.set(entityTypeName, null);
          return null;
        }
        fields.push(sel.alias?.value ?? sel.name.value);
      }
    }
    if (fields.length === 1 && fields[0]) {
      result = fields[0];
    }
  }
  byType.set(entityTypeName, result);
  return result;
}

function mergeHasAmbiguousEntryPoints(nodeSubschema: Subschema, entityTypeName: string): boolean {
  const entryPoints = (
    nodeSubschema.merge?.[entityTypeName] as { entryPoints?: readonly unknown[] } | undefined
  )?.entryPoints;
  return entryPoints != null && entryPoints.length > 1;
}

/**
 * Per batched merge entry: whether `key()` is a single-scalar value-equal
 * projection of the merge selection field. Learned once from the first parent
 * so later plan-source lookups skip `entry.key` (federation id/upc).
 * Multi-field / transforming keys / cacheKeyFn stay on
 * {@link representationKeyParts}.
 */
const plainFieldProjectionByEntry = new WeakMap<object, boolean>();

function entryAllowsStampedFieldMatch(
  entry: {
    key: (parent: any) => any;
    dataLoaderOptions?: { cacheKeyFn?: ((key: any) => any) | null };
  },
  stampedParent: Record<string, any>,
  simpleField: string,
): boolean {
  // Federation always installs cacheKeyFn; that must not block the field fast
  // path when key() is still a single-scalar projection of the selection field.
  // Composite selections never reach here (simpleField is null); cacheKeyFn
  // typeof collisions stay on representationKeyParts.
  const cached = plainFieldProjectionByEntry.get(entry);
  if (cached != null) {
    return cached;
  }
  const parentVal = stampedParent[simpleField];
  if (parentVal == null) {
    return false;
  }
  let key: unknown;
  try {
    key = entry.key(stampedParent);
  } catch {
    plainFieldProjectionByEntry.set(entry, false);
    return false;
  }
  if (key == null) {
    return false;
  }
  const scalarField = detectSingleScalarField(key);
  const ok = scalarField != null && (key as Record<string, unknown>)[scalarField] === parentVal;
  // Only cache a positive or a definitive multi-field/transform miss. A null
  // key on one parent must not poison later complete parents.
  if (scalarField == null || ok) {
    plainFieldProjectionByEntry.set(entry, ok);
  }
  return ok;
}

/**
 * Plan-stamped sources/copy: copy from objects registered under `reuseFrom`
 * node ids when type + merge-key identity match and the reuse selection is
 * satisfied.
 *
 * Hot path: when the merge selection is a single plain field and the batched
 * `key()` (or classic selectionSet fingerprint) is a value-equal projection of
 * that stamped field, match sources by stamped field only (federation `id` /
 * `upc`). Otherwise identity always goes through {@link representationKeyParts}.
 * Multi-entryPoint namespaces decline reuse.
 */
export function tryReuseFromPlanSources(
  ctx: BackboneExecutionContext,
  parent: Record<string, any>,
  reuseFrom: readonly string[] | undefined,
  reuseSelection: StitchReuseSelection | undefined,
  nodeSubschema: Subschema,
  entityTypeName: string,
  remaps?: Record<string, string>,
): boolean {
  if (!reuseFrom?.length || reuseSelection == null) {
    return false;
  }
  if (ctx.errors.length) {
    return false;
  }
  if (reuseSelectionSatisfiedBy(parent, reuseSelection, ctx.schema)) {
    return true;
  }
  const producers = ctx.reuseProducersById;
  if (producers == null || producers.size === 0) {
    return false;
  }
  // productsByUpc vs productsBySku can share a raw key value under composite
  // batched identity — decline plan-source reuse when namespaces are ambiguous.
  if (mergeHasAmbiguousEntryPoints(nodeSubschema, entityTypeName)) {
    return false;
  }
  // Classic selectionSet fingerprint ignores args()/resolve(). When either can
  // distinguish parents beyond selected fields, decline plan-source copy rather
  // than calling call-count-sensitive callbacks for identity. Hash-path reuse
  // still uses selectionSet fields only.
  const batchedEntry = getBatchedMergeEntry(nodeSubschema, entityTypeName);
  const classicMerge = nodeSubschema.merge?.[entityTypeName];
  if (
    batchedEntry == null &&
    classicMerge?.selectionSet != null &&
    (typeof classicMerge.args === 'function' || typeof classicMerge.resolve === 'function')
  ) {
    return false;
  }
  const parentType = parent.__typename;
  const simpleField = singleKeyFieldFromMerge(nodeSubschema, entityTypeName);
  if (simpleField != null) {
    const stampedParent = parentWithStitchKeysAsFields(parent);
    const parentFastKey = stampedParent[simpleField];
    if (parentFastKey != null) {
      const canFastMatch =
        batchedEntry != null
          ? entryAllowsStampedFieldMatch(batchedEntry, stampedParent, simpleField)
          : // Classic selectionSet identity is the selected fields themselves.
            true;
      if (canFastMatch) {
        for (const id of reuseFrom) {
          const sources = producers.get(id);
          if (!sources?.length) {
            continue;
          }
          for (const source of sources) {
            if (
              parentType != null &&
              source.__typename != null &&
              source.__typename !== parentType
            ) {
              continue;
            }
            const stampedSource = parentWithStitchKeysAsFields(source);
            if (stampedSource[simpleField] !== parentFastKey) {
              continue;
            }
            if (!reuseSelectionSatisfiedBy(source, reuseSelection, ctx.schema)) {
              continue;
            }
            copyReuseSelection(parent, source, reuseSelection, ctx.schema);
            return true;
          }
        }
        return false;
      }
    }
  }
  const parentParts = representationKeyParts(parent, nodeSubschema, entityTypeName);
  if (parentParts == null) {
    return false;
  }
  const stampedParent = simpleField != null ? parentWithStitchKeysAsFields(parent) : null;
  const parentFastKey =
    simpleField != null && stampedParent != null ? stampedParent[simpleField] : undefined;
  for (const id of reuseFrom) {
    const sources = producers.get(id);
    if (!sources?.length) {
      continue;
    }
    for (const source of sources) {
      if (parentType != null && source.__typename != null && source.__typename !== parentType) {
        continue;
      }
      if (simpleField != null && parentFastKey != null) {
        const stampedSource = parentWithStitchKeysAsFields(source);
        if (stampedSource[simpleField] !== parentFastKey) {
          continue;
        }
      }
      const sourceParts = representationKeyParts(source, nodeSubschema, entityTypeName);
      if (
        sourceParts == null ||
        sourceParts.kind !== parentParts.kind ||
        sourceParts.identity !== parentParts.identity
      ) {
        continue;
      }
      if (!reuseSelectionSatisfiedBy(source, reuseSelection, ctx.schema)) {
        continue;
      }
      copyReuseSelection(parent, source, reuseSelection, ctx.schema);
      return true;
    }
  }
  return false;
}

/**
 * Copy reused fields onto parent when a prior node already produced the same
 * representation with the needed leaves. Returns true when parent is complete.
 *
 * Prefers plan-stamped {@link reuseFrom} producers, then the hash store /
 * presence shortcuts.
 */
export function tryReuseEntityIntoParent(
  ctx: BackboneExecutionContext,
  nodeSubschema: Subschema,
  entityTypeName: string,
  parent: Record<string, any>,
  _selectionSet: SelectionSetNode,
  contextIdentity?: string | null,
  reuseSelection?: StitchReuseSelection,
  reuseFrom?: readonly string[],
): boolean {
  if (reuseSelection == null) {
    return false;
  }
  const hasContextIdentity = contextIdentity != null && contextIdentity !== '';
  // Plan-stamped copy is not safe across context groups.
  if (
    !hasContextIdentity &&
    tryReuseFromPlanSources(ctx, parent, reuseFrom, reuseSelection, nodeSubschema, entityTypeName)
  ) {
    return true;
  }
  if (!entityReuseAllowed(ctx) || !ctx.entityByRepHash?.size) {
    // Fall back: parent already has the needed selection from an earlier merge.
    // Contextual nodes must not reuse on presence alone — a prior node may have
    // written the same leaves under a different context identity.
    if (hasContextIdentity) {
      return false;
    }
    return reuseSelectionSatisfiedBy(parent, reuseSelection, ctx.schema);
  }
  // Presence shortcut is only safe without a context identity. Contextual
  // reuse must match the stored representation under the same group key.
  if (!hasContextIdentity && reuseSelectionSatisfiedBy(parent, reuseSelection, ctx.schema)) {
    return true;
  }
  const leaf = representationLeaf(parent, nodeSubschema, entityTypeName, contextIdentity);
  if (!leaf) {
    return false;
  }
  const cached = ctx.entityByRepHash.bySub.get(nodeSubschema)?.get(entityTypeName)?.get(leaf);
  if (!cached || !reuseSelectionSatisfiedBy(cached, reuseSelection, ctx.schema)) {
    return false;
  }
  copyReuseSelection(parent, cached, reuseSelection, ctx.schema);
  return true;
}
