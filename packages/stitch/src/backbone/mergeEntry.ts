import {
  getNamedType,
  isAbstractType,
  isInputObjectType,
  isListType,
  isNonNullType,
  isScalarType,
  Kind,
  visit,
  type DocumentNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLInputType,
  type GraphQLSchema,
  type GraphQLType,
  type ListTypeNode,
  type NamedTypeNode,
  type NameNode,
  type OperationDefinitionNode,
  type OperationTypeNode,
  type SelectionNode,
  type SelectionSetNode,
  type TypeNode,
  type VariableDefinitionNode,
} from 'graphql';
import type { MergedTypeEntryPoint, Subschema } from '@graphql-tools/delegate';
import { parseSelectionSet } from '@graphql-tools/utils';
import { createSharedCacheKeyFn } from './representationIdentity.js';
import { mergeKeyResponseName, readStitchedMergeKeyField } from './stitchKeyAlias.js';

export type BatchedMergeEntry = {
  fieldName: string;
  key: (originalResult: any) => any;
  argsFromKeys: (keys: ReadonlyArray<any>) => Record<string, any>;
  valuesFromResults?: (results: any, keys?: ReadonlyArray<any>) => any;
  dataLoaderOptions?: { cacheKeyFn?: (key: any) => any };
};

/**
 * True when `parent` carries the top-level fields of an entry's selectionSet.
 * Used so multi-entry pick does not treat `{ upc: undefined }` from a naive
 * `({ upc }) => ({ upc })` key as a usable representation.
 */
export function entryPointAppliesToParent(
  entryPoint: Pick<MergedTypeEntryPoint, 'selectionSet'>,
  parent: any,
): boolean {
  if (parent == null || entryPoint.selectionSet == null) {
    return parent != null;
  }
  const selectionSet =
    typeof entryPoint.selectionSet === 'string'
      ? parseSelectionSet(entryPoint.selectionSet, { noLocation: true })
      : entryPoint.selectionSet;
  for (const sel of selectionSet.selections) {
    if (sel.kind !== Kind.FIELD || sel.name.value === '__typename') {
      continue;
    }
    if (readStitchedMergeKeyField(parent, mergeKeyResponseName(sel)) === undefined) {
      return false;
    }
  }
  return true;
}

/**
 * Resolve a batched type-merge entry from subschema merge config.
 * Works for federation `_entities` and plain stitching (`usersByIds`, etc.).
 *
 * Multi-`entryPoints` (clone-less): when every entry shares the same merge
 * field, returns a composite `key` that picks the first entry whose selection
 * is present and key is non-null on the parent. Different fieldNames fall back
 * to the first usable entry (per-parent classic resolve still walks all entries).
 */
const batchedMergeEntryCache = new WeakMap<Subschema, Map<string, BatchedMergeEntry | null>>();

export function getBatchedMergeEntry(
  subschema: Subschema,
  typeName: string,
): BatchedMergeEntry | null {
  let byType = batchedMergeEntryCache.get(subschema);
  if (byType == null) {
    byType = new Map();
    batchedMergeEntryCache.set(subschema, byType);
  } else if (byType.has(typeName)) {
    return byType.get(typeName) ?? null;
  }
  const entry = resolveBatchedMergeEntry(subschema, typeName);
  byType.set(typeName, entry);
  return entry;
}

function resolveBatchedMergeEntry(
  subschema: Subschema,
  typeName: string,
): BatchedMergeEntry | null {
  const mergeConfig = subschema.merge?.[typeName];
  if (!mergeConfig) {
    return null;
  }
  if (
    mergeConfig.key != null &&
    mergeConfig.argsFromKeys != null &&
    mergeConfig.fieldName != null
  ) {
    return {
      fieldName: mergeConfig.fieldName,
      key: mergeConfig.key,
      argsFromKeys: mergeConfig.argsFromKeys,
      valuesFromResults: mergeConfig.valuesFromResults,
      dataLoaderOptions: mergeConfig.dataLoaderOptions,
    };
  }
  const eps = mergeConfig.entryPoints?.filter(
    e => e.key != null && e.argsFromKeys != null && e.fieldName != null,
  );
  if (eps == null || eps.length === 0) {
    return null;
  }
  if (eps.length === 1) {
    const ep = eps[0]!;
    return {
      fieldName: ep.fieldName!,
      key: ep.key!,
      argsFromKeys: ep.argsFromKeys!,
      // Parent merge defaults overlay onto entryPoints in stitchingInfo; honor
      // per-entry valuesFromResults when set, else the type-level default.
      valuesFromResults: ep.valuesFromResults ?? mergeConfig.valuesFromResults,
      dataLoaderOptions: ep.dataLoaderOptions,
    };
  }
  const first = eps[0]!;
  const sameField = eps.every(e => e.fieldName === first.fieldName);
  const cacheKeyFns = eps.map(e => e.dataLoaderOptions?.cacheKeyFn);
  const shared = cacheKeyFns.every(fn => fn === cacheKeyFns[0])
    ? undefined
    : createSharedCacheKeyFn(cacheKeyFns);
  const sharedCacheKeyFn = shared ? shared.cacheKeyFn : cacheKeyFns[0];
  const compositeKey = (parent: any) => {
    for (const ep of eps) {
      if (!entryPointAppliesToParent(ep, parent)) {
        continue;
      }
      const k = ep.key!(parent);
      if (k != null) {
        shared?.rememberKey(k, ep.dataLoaderOptions?.cacheKeyFn);
        return k;
      }
    }
    return null;
  };
  // Prefer a shared valuesFromResults when every entry agrees (or only the
  // type-level default is set). Conflicting callbacks must not use the
  // positional raw-batch/merge path (undefined would look like "no unwrap"
  // and mis-assign reordered results) - fall back to classic multi-entry.
  const valuesFns = eps.map(e => e.valuesFromResults ?? mergeConfig.valuesFromResults);
  const valuesAgree = valuesFns.every(fn => fn === valuesFns[0]);
  if (!valuesAgree) {
    return null;
  }
  const sharedValuesFromResults = valuesFns[0];
  if (!sameField) {
    return {
      fieldName: first.fieldName!,
      key: compositeKey,
      // argsFromKeys may differ per fieldName; callers with mixed fieldNames
      // should not use the raw batch path - classic multi-entry resolve does.
      argsFromKeys: first.argsFromKeys!,
      valuesFromResults: sharedValuesFromResults,
      dataLoaderOptions: {
        ...first.dataLoaderOptions,
        cacheKeyFn: sharedCacheKeyFn,
      },
    };
  }
  return {
    fieldName: first.fieldName!,
    key: compositeKey,
    argsFromKeys: first.argsFromKeys!,
    valuesFromResults: sharedValuesFromResults,
    dataLoaderOptions: {
      ...first.dataLoaderOptions,
      cacheKeyFn: sharedCacheKeyFn,
    },
  };
}

/**
 * Planner-injected / stamped `__typename` often ends up on merge parents and is
 * copied into `key()` results via `usedProperties`. Federation `_entities`
 * representations need `__typename`; typed key inputs (`ProductKey`, etc.)
 * reject it as an unknown field.
 *
 * Keys are passed to `argsFromKeys` unchanged — custom callbacks may map
 * `__typename` into another argument (e.g. `kind`). Scrub `__typename` from the
 * *argument payload* after the callback instead ({@link scrubTypenameFromMergeArgs}).
 */
export function scrubMergeKeysForArgs(fieldName: string, keys: ReadonlyArray<any>): any[] {
  // Historical name kept for call-site stability. Do not strip __typename here —
  // that broke custom byKeys that read it. Prefer {@link mergeArgsFromKeys}.
  void fieldName;
  return keys as any[];
}

/** Run `argsFromKeys` then scrub `__typename` from the GraphQL arg payload. */
export function mergeArgsFromKeys(
  entry: {
    fieldName: string;
    argsFromKeys: (keys: ReadonlyArray<any>) => Record<string, any>;
  },
  keys: ReadonlyArray<any>,
  schema?: GraphQLSchema | null,
): Record<string, any> {
  return scrubTypenameFromMergeArgs(entry.fieldName, entry.argsFromKeys(keys), schema);
}

/**
 * Remove `__typename` from typed input-object values inside merge-field args.
 * Leave `_entities` representations and opaque custom-scalar payloads intact.
 */
export function scrubTypenameFromMergeArgs(
  fieldName: string,
  args: Record<string, any>,
  schema?: GraphQLSchema | null,
): Record<string, any> {
  if (fieldName === '_entities' || args == null || typeof args !== 'object') {
    return args;
  }
  const argTypes = mergeFieldArgTypes(schema, fieldName);
  let changed = false;
  const out: Record<string, any> = Object.create(null);
  for (const [name, value] of Object.entries(args)) {
    out[name] = scrubTypenameDeep(value, argTypes?.get(name), () => {
      changed = true;
    });
  }
  return changed ? out : args;
}

function mergeFieldArgTypes(
  schema: GraphQLSchema | null | undefined,
  fieldName: string,
): Map<string, GraphQLInputType> | undefined {
  if (schema == null) {
    return undefined;
  }
  const field = schema.getQueryType()?.getFields()[fieldName];
  if (field == null) {
    return undefined;
  }
  const map = new Map<string, GraphQLInputType>();
  for (const arg of field.args) {
    map.set(arg.name, arg.type);
  }
  return map;
}

function scrubTypenameDeep(
  value: unknown,
  inputType: GraphQLInputType | undefined,
  note: () => void,
): unknown {
  if (value == null || typeof value !== 'object') {
    return value;
  }
  let type = inputType;
  while (type != null && isNonNullType(type)) {
    type = type.ofType;
  }
  // Opaque custom scalars (e.g. JSON) may embed `__typename` as data — do not
  // walk them. Specified scalars are identity here as well.
  if (type != null && isScalarType(type)) {
    return value;
  }
  if (type != null && isListType(type)) {
    const itemType = type.ofType as GraphQLInputType;
    // GraphQL singleton-list coercion: scrub a bare object as one list item.
    // Custom scalar items stay opaque via itemType (no deep walk).
    if (!Array.isArray(value)) {
      return scrubTypenameDeep(value, itemType, note);
    }
    let arrChanged = false;
    const next = value.map(item => {
      const scrubbed = scrubTypenameDeep(item, itemType, note);
      if (scrubbed !== item) {
        arrChanged = true;
      }
      return scrubbed;
    });
    return arrChanged ? next : value;
  }
  if (Array.isArray(value)) {
    // No schema list type: preserve historical deep scrub for bare lists.
    let arrChanged = false;
    const next = value.map(item => {
      const scrubbed = scrubTypenameDeep(item, undefined, note);
      if (scrubbed !== item) {
        arrChanged = true;
      }
      return scrubbed;
    });
    return arrChanged ? next : value;
  }
  if (type != null && !isInputObjectType(type)) {
    // Enum / other non-object inputs — nothing to scrub inside.
    return value;
  }
  const fieldMap = type != null && isInputObjectType(type) ? type.getFields() : undefined;
  const record = value as Record<string, unknown>;
  let objChanged = false;
  const next: Record<string, unknown> = Object.create(null);
  for (const key of Object.keys(record)) {
    if (key === '__typename') {
      objChanged = true;
      note();
      continue;
    }
    const childType = fieldMap?.[key]?.type;
    const child = scrubTypenameDeep(record[key], childType, note);
    if (child !== record[key]) {
      objChanged = true;
    }
    next[key] = child;
  }
  return objChanged ? next : value;
}

/** Single arg name from `argsFromKeys([])` - multi-arg merges stay on Transformer. */
export function inferMergeArgName(
  argsFromKeys: (keys: ReadonlyArray<any>) => Record<string, any>,
): string | null {
  const sample = argsFromKeys([]);
  if (sample == null || typeof sample !== 'object') {
    return null;
  }
  const names = Object.keys(sample);
  return names.length === 1 ? names[0]! : null;
}

function typeToAST(type: GraphQLType): TypeNode {
  if (isNonNullType(type)) {
    // GraphQLNonNull.ofType is never itself NonNull; AST NonNull only wraps
    // Named | List.
    const ofType = typeToAST(type.ofType) as NamedTypeNode | ListTypeNode;
    return { kind: Kind.NON_NULL_TYPE, type: ofType };
  }
  if (isListType(type)) {
    return { kind: Kind.LIST_TYPE, type: typeToAST(type.ofType) };
  }
  return {
    kind: Kind.NAMED_TYPE,
    name: { kind: Kind.NAME, value: type.name },
  };
}

type MergedFieldUse = {
  argsKey: string;
  type: GraphQLType | undefined;
  selectionSet: SelectionSetNode | undefined;
};

function argumentKey(field: FieldNode): string {
  if (!field.arguments?.length) {
    return '';
  }
  return field.arguments
    .map(arg => `${arg.name.value}:${JSON.stringify(arg.value)}`)
    .sort()
    .join(',');
}

function printedType(type: GraphQLType): string {
  return String(type);
}

function ofType(type: GraphQLType): GraphQLType | undefined {
  return (type as { ofType?: GraphQLType }).ofType;
}

/** Same structural rule as GraphQL overlapping-field merge. */
function typesConflict(type1: GraphQLType, type2: GraphQLType): boolean {
  if (type1 === type2) {
    return false;
  }
  const printed1 = printedType(type1);
  const printed2 = printedType(type2);
  const list1 = printed1.startsWith('[');
  const list2 = printed2.startsWith('[');
  if (list1 || list2) {
    if (!list1 || !list2) {
      return true;
    }
    const inner1 = ofType(type1);
    const inner2 = ofType(type2);
    return inner1 == null || inner2 == null ? printed1 !== printed2 : typesConflict(inner1, inner2);
  }
  const nonNull1 = printed1.endsWith('!');
  const nonNull2 = printed2.endsWith('!');
  if (nonNull1 || nonNull2) {
    if (!nonNull1 || !nonNull2) {
      return true;
    }
    const inner1 = ofType(type1);
    const inner2 = ofType(type2);
    return inner1 == null || inner2 == null ? printed1 !== printed2 : typesConflict(inner1, inner2);
  }
  const leaf1 = typeof (type1 as { getFields?: unknown }).getFields !== 'function';
  const leaf2 = typeof (type2 as { getFields?: unknown }).getFields !== 'function';
  if (leaf1 || leaf2) {
    return (
      leaf1 !== leaf2 || (type1 as { name?: string }).name !== (type2 as { name?: string }).name
    );
  }
  return false;
}

function namedOutputType(type: GraphQLType | undefined): GraphQLType | undefined {
  let current = type;
  while (current && ofType(current)) {
    current = ofType(current);
  }
  return current;
}

function fieldDefinition(
  parentType: GraphQLType | undefined,
  fieldName: string,
): { type?: GraphQLType } | undefined {
  if (fieldName === '__typename') {
    return { type: undefined };
  }
  const fields = (
    parentType as { getFields?: () => Record<string, { type?: GraphQLType }> } | undefined
  )?.getFields?.();
  return fields?.[fieldName];
}

type MergeFragments = Record<string, FragmentDefinitionNode>;

/** The fragment a spread names, once for each `seen`. */
function unseenFragment(
  fragments: MergeFragments | undefined,
  name: string,
  seen: Set<string>,
): FragmentDefinitionNode | undefined {
  const fragment = fragments?.[name];
  if (fragment == null || seen.has(name)) {
    return undefined;
  }
  seen.add(name);
  return fragment;
}

/**
 * True when alias selections cannot share one merge-field selection.
 * Reads types from the subgraph schema object so a second GraphQL copy cannot
 * reject a compatible batch.
 */
function mergedAliasSelectionInvalid(
  schema: GraphQLSchema,
  aliases: Array<{ entityTypeName: string; selectionSet: SelectionSetNode }>,
  fragments: MergeFragments | undefined,
): boolean {
  // Pairs of nested selections already found compatible. Shared fragments repeat the same pairs.
  const compatible = fragments && new Map<SelectionSetNode, Map<SelectionSetNode, string>>();
  const pairKey = (earlier: MergedFieldUse, use: MergedFieldUse) =>
    `${namedOutputType(earlier.type)}|${namedOutputType(use.type)}`;
  const selectionInvalid = (
    parentType: GraphQLType | undefined,
    selectionSet: SelectionSetNode,
    uses: Map<string, MergedFieldUse[]>,
    seen: Set<string> = new Set(),
  ): boolean => {
    for (const selection of selectionSet.selections) {
      if (selection.kind === Kind.FRAGMENT_SPREAD) {
        const fragment = unseenFragment(fragments, selection.name.value, seen);
        if (
          fragment &&
          selectionInvalid(
            schema.getType(fragment.typeCondition.name.value),
            fragment.selectionSet,
            uses,
            seen,
          )
        ) {
          return true;
        }
        continue;
      }
      if (selection.kind === Kind.INLINE_FRAGMENT) {
        const nextType = selection.typeCondition
          ? schema.getType(selection.typeCondition.name.value)
          : parentType;
        if (selectionInvalid(nextType, selection.selectionSet, uses, seen)) {
          return true;
        }
        continue;
      }
      const responseName = selection.alias?.value ?? selection.name.value;
      const definition = fieldDefinition(parentType, selection.name.value);
      // A field missing from this schema object is not a merge conflict.
      // Splitting would send the same field in each alias document.
      if (selection.name.value !== '__typename' && definition == null) {
        continue;
      }
      const use: MergedFieldUse = {
        argsKey: argumentKey(selection),
        type: definition?.type,
        selectionSet: selection.selectionSet,
      };
      const previous = uses.get(responseName);
      if (!previous) {
        uses.set(responseName, [use]);
        continue;
      }
      for (const earlier of previous) {
        if (earlier.argsKey !== use.argsKey) {
          return true;
        }
        if (earlier.type && use.type && typesConflict(earlier.type, use.type)) {
          return true;
        }
        if (earlier.selectionSet && use.selectionSet) {
          let pairs = compatible?.get(earlier.selectionSet);
          const key = compatible && pairKey(earlier, use);
          if (pairs != null && pairs.get(use.selectionSet) === key) {
            continue;
          }
          const nested = new Map<string, MergedFieldUse[]>();
          if (
            selectionInvalid(namedOutputType(earlier.type), earlier.selectionSet, nested) ||
            selectionInvalid(namedOutputType(use.type), use.selectionSet, nested)
          ) {
            return true;
          }
          if (compatible && key != null) {
            if (pairs == null) {
              pairs = new Map();
              compatible.set(earlier.selectionSet, pairs);
            }
            pairs.set(use.selectionSet, key);
          }
        }
      }
      previous.push(use);
    }
    return false;
  };
  const uses = new Map<string, MergedFieldUse[]>();
  return aliases.some(alias =>
    selectionInvalid(schema.getType(alias.entityTypeName), alias.selectionSet, uses),
  );
}

/**
 * Document response key rewritten back to the client field after a BatchFetch.
 * `renames` maps a subgraph alias to the client response key. `fields` holds
 * nested restores under the client response key.
 */
export type MergeFieldAliasRestore = {
  renames?: Readonly<Record<string, string>>;
  fields?: Readonly<Record<string, MergeFieldAliasRestore>>;
};

function setOwnRecordValue<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

function ownRecordValue<T>(target: Record<string, T> | undefined, key: string): T | undefined {
  if (target == null || !Object.prototype.hasOwnProperty.call(target, key)) {
    return undefined;
  }
  return target[key];
}

/** Equal restores share one record, and each pair of records is merged once. */
type RestoreCache = {
  ids: WeakMap<MergeFieldAliasRestore, number>;
  byContent: Map<string, MergeFieldAliasRestore>;
  merges: WeakMap<MergeFieldAliasRestore, WeakMap<MergeFieldAliasRestore, MergeFieldAliasRestore>>;
};

function internRestore(
  cache: RestoreCache,
  restore: MergeFieldAliasRestore,
): MergeFieldAliasRestore {
  if (cache.ids.has(restore)) {
    return restore;
  }
  const parts: string[] = [];
  for (const [key, value] of Object.entries(restore.renames ?? {})) {
    parts.push(`${key}=${value}`);
  }
  for (const [key, value] of Object.entries(restore.fields ?? {})) {
    parts.push(`${key}>${cache.ids.get(internRestore(cache, value))}`);
  }
  const content = parts.sort().join(',');
  const known = cache.byContent.get(content);
  const result = known ?? restore;
  cache.byContent.set(content, result);
  const id = cache.ids.get(result) ?? cache.byContent.size;
  cache.ids.set(result, id);
  cache.ids.set(restore, id);
  return result;
}

function mergeMergeFieldAliasRestore(
  prev: MergeFieldAliasRestore | undefined,
  next: MergeFieldAliasRestore | undefined,
  cache?: RestoreCache,
): MergeFieldAliasRestore | undefined {
  if (prev == null) {
    return next;
  }
  if (next == null) {
    return prev;
  }
  if (cache != null) {
    const left = internRestore(cache, prev);
    const right = internRestore(cache, next);
    if (left === right) {
      return left;
    }
    let byRight = cache.merges.get(left);
    if (byRight == null) {
      byRight = new WeakMap();
      cache.merges.set(left, byRight);
    }
    let merged = byRight.get(right);
    if (merged == null) {
      merged = internRestore(cache, joinRestores(left, right, cache));
      byRight.set(right, merged);
    }
    return merged;
  }
  return joinRestores(prev, next, cache);
}

function joinRestores(
  prev: MergeFieldAliasRestore,
  next: MergeFieldAliasRestore,
  cache: RestoreCache | undefined,
): MergeFieldAliasRestore {
  const renames: Record<string, string> = { ...prev.renames };
  for (const key of Object.keys(next.renames ?? {})) {
    setOwnRecordValue(renames, key, next.renames![key]!);
  }
  const fields: Record<string, MergeFieldAliasRestore> = { ...prev.fields };
  for (const key of Object.keys(next.fields ?? {})) {
    const merged = mergeMergeFieldAliasRestore(
      ownRecordValue(fields, key),
      next.fields![key],
      cache,
    );
    if (merged != null) {
      setOwnRecordValue(fields, key, merged);
    }
  }
  return {
    ...(Object.keys(renames).length ? { renames } : {}),
    ...(Object.keys(fields).length ? { fields } : {}),
  };
}

function isRestoredComposite(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function mergeRestoredComposite(existing: unknown, incoming: unknown): unknown {
  if (Array.isArray(existing) && Array.isArray(incoming)) {
    const merged = existing.slice();
    const shared = Math.min(existing.length, incoming.length);
    for (let i = 0; i < shared; i++) {
      merged[i] = mergeRestoredComposite(existing[i], incoming[i]);
    }
    for (let i = existing.length; i < incoming.length; i++) {
      merged[i] = incoming[i];
    }
    return merged;
  }
  if (!isRestoredComposite(existing) || !isRestoredComposite(incoming)) {
    return incoming;
  }
  const merged: Record<string, unknown> = { ...existing };
  for (const key of Object.keys(incoming)) {
    setOwnRecordValue(
      merged,
      key,
      Object.prototype.hasOwnProperty.call(merged, key)
        ? mergeRestoredComposite(merged[key], incoming[key])
        : incoming[key],
    );
  }
  return merged;
}

type AliasFieldUse = {
  aliasIndex: number;
  field: FieldNode;
  responseName: string;
  type: GraphQLType | undefined;
};

function collectAliasFieldUses(
  schema: GraphQLSchema,
  aliasIndex: number,
  parentType: GraphQLType | undefined,
  selectionSet: SelectionSetNode,
  uses: Map<string, AliasFieldUse[]>,
  fragments: MergeFragments | undefined,
  seen: Set<string> = new Set(),
): void {
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FRAGMENT_SPREAD) {
      const fragment = unseenFragment(fragments, selection.name.value, seen);
      if (fragment) {
        collectAliasFieldUses(
          schema,
          aliasIndex,
          schema.getType(fragment.typeCondition.name.value),
          fragment.selectionSet,
          uses,
          fragments,
          seen,
        );
      }
      continue;
    }
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      const nextType = selection.typeCondition
        ? schema.getType(selection.typeCondition.name.value)
        : parentType;
      collectAliasFieldUses(
        schema,
        aliasIndex,
        nextType,
        selection.selectionSet,
        uses,
        fragments,
        seen,
      );
      continue;
    }
    const responseName = selection.alias?.value ?? selection.name.value;
    const definition = fieldDefinition(parentType, selection.name.value);
    if (selection.name.value !== '__typename' && definition == null) {
      continue;
    }
    const use: AliasFieldUse = {
      aliasIndex,
      field: selection,
      responseName,
      type: definition?.type,
    };
    const previous = uses.get(responseName);
    if (previous) {
      previous.push(use);
    } else {
      uses.set(responseName, [use]);
    }
  }
}

function aliasArgsOrTypesConflict(uses: readonly AliasFieldUse[]): boolean {
  for (let i = 0; i < uses.length; i++) {
    for (let j = i + 1; j < uses.length; j++) {
      const left = uses[i]!;
      const right = uses[j]!;
      if (argumentKey(left.field) !== argumentKey(right.field)) {
        return true;
      }
      if (left.type && right.type && typesConflict(left.type, right.type)) {
        return true;
      }
    }
  }
  return false;
}

function collectNestedAliasUses(
  schema: GraphQLSchema,
  uses: readonly AliasFieldUse[],
  fragments: MergeFragments | undefined,
): Map<string, AliasFieldUse[]> {
  const nested = new Map<string, AliasFieldUse[]>();
  const seenByAlias = fragments && new Map<number, Set<string>>();
  for (const use of uses) {
    if (!use.field.selectionSet) {
      continue;
    }
    let seen = seenByAlias?.get(use.aliasIndex);
    if (seenByAlias && seen == null) {
      seen = new Set();
      seenByAlias.set(use.aliasIndex, seen);
    }
    collectAliasFieldUses(
      schema,
      use.aliasIndex,
      namedOutputType(use.type),
      use.field.selectionSet,
      nested,
      fragments,
      seen,
    );
  }
  return nested;
}

/** Results of `aliasGroupConflicts` by the fields of the group, for shared fragments. */
type GroupConflicts = { ids: Map<FieldNode, number>; results: Map<string, boolean> };

function groupKey(uses: readonly AliasFieldUse[], known: GroupConflicts): string {
  return uses
    .map(use => {
      let id = known.ids.get(use.field);
      if (id == null) {
        id = known.ids.size;
        known.ids.set(use.field, id);
      }
      return `${use.aliasIndex}:${id}:${namedOutputType(use.type)}`;
    })
    .join();
}

function aliasGroupConflicts(
  schema: GraphQLSchema,
  uses: readonly AliasFieldUse[],
  fragments: MergeFragments | undefined,
  known?: GroupConflicts,
): boolean {
  let key: string | undefined;
  if (known) {
    key = groupKey(uses, known);
    const result = known.results.get(key);
    if (result !== undefined) {
      return result;
    }
  }
  let conflicts = aliasArgsOrTypesConflict(uses);
  if (!conflicts) {
    const nested = collectNestedAliasUses(schema, uses, fragments);
    for (const group of nested.values()) {
      if (aliasGroupConflicts(schema, group, fragments, known)) {
        conflicts = true;
        break;
      }
    }
  }
  if (known && key != null) {
    known.results.set(key, conflicts);
  }
  return conflicts;
}

function responseNamesInSelection(
  selectionSet: SelectionSetNode,
  names: Set<string>,
  fragments: MergeFragments | undefined,
  seen: Set<string> = new Set(),
): void {
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FRAGMENT_SPREAD) {
      const fragment = unseenFragment(fragments, selection.name.value, seen);
      if (fragment) {
        responseNamesInSelection(fragment.selectionSet, names, fragments, seen);
      }
      continue;
    }
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      responseNamesInSelection(selection.selectionSet, names, fragments, seen);
      continue;
    }
    names.add(selection.alias?.value ?? selection.name.value);
  }
}

function allocateFieldAlias(aliasIndex: number, responseName: string, used: Set<string>): string {
  const safe = responseName.replace(/[^_0-9A-Za-z]/g, '_');
  let name = `a${aliasIndex}_${safe}`;
  let n = 0;
  while (used.has(name)) {
    name = `a${aliasIndex}_${safe}_${n++}`;
  }
  used.add(name);
  return name;
}

/** Rewrites of shared fragments, so each one is rewritten once for an alias and a level. */
type SharedRewrite = {
  fragments: MergeFragments;
  rewrites: WeakMap<Map<string, AliasFieldUse[]>, Map<string, FragmentRewrite>>;
  levels: Map<string, RewriteLevel>;
  aliases: WeakMap<Set<string>, Map<string, string>>;
  conflicts: GroupConflicts;
  restores: RestoreCache;
  next: number;
};

type FragmentRewrite = { name: string; restore?: MergeFieldAliasRestore };

type RewriteLevel = { uses: Map<string, AliasFieldUse[]>; names: Set<string> };

/** One level for every equal set of nested fields, so equal levels share their rewrites. */
function sharedLevel(
  shared: SharedRewrite,
  uses: Map<string, AliasFieldUse[]>,
  names: Set<string>,
): RewriteLevel {
  const key = `${[...uses.values()].map(group => groupKey(group, shared.conflicts)).join(';')}|${[...names].join()}`;
  let level = shared.levels.get(key);
  if (level == null) {
    level = { uses, names };
    shared.levels.set(key, level);
  }
  return level;
}

/** The same alias for every occurrence of a field in one alias and level. */
function sharedFieldAlias(
  shared: SharedRewrite,
  aliasIndex: number,
  responseName: string,
  usedNames: Set<string>,
): string {
  let byName = shared.aliases.get(usedNames);
  if (byName == null) {
    byName = new Map();
    shared.aliases.set(usedNames, byName);
  }
  const key = `${aliasIndex}:${responseName}`;
  let alias = byName.get(key);
  if (alias == null) {
    alias = allocateFieldAlias(aliasIndex, responseName, usedNames);
    byName.set(key, alias);
  }
  return alias;
}

function rewriteSharedFragment(
  shared: SharedRewrite,
  fragment: FragmentDefinitionNode,
  aliasIndex: number,
  levelUses: Map<string, AliasFieldUse[]>,
  rewrite: () => { selectionSet: SelectionSetNode; restore?: MergeFieldAliasRestore },
): FragmentRewrite {
  let byFragment = shared.rewrites.get(levelUses);
  if (byFragment == null) {
    byFragment = new Map();
    shared.rewrites.set(levelUses, byFragment);
  }
  const name = fragment.name.value;
  const key = `${aliasIndex}:${name}`;
  const known = byFragment.get(key);
  if (known) {
    return known;
  }
  const result: FragmentRewrite = { name };
  byFragment.set(key, result);
  const rewritten = rewrite();
  if (rewritten.selectionSet !== fragment.selectionSet) {
    let copy = `_stitchAlias${shared.next++}`;
    while (shared.fragments[copy] != null) {
      copy = `_stitchAlias${shared.next++}`;
    }
    shared.fragments[copy] = {
      ...fragment,
      name: { kind: Kind.NAME, value: copy },
      selectionSet: rewritten.selectionSet,
    };
    result.name = copy;
  }
  result.restore = rewritten.restore;
  return result;
}

function addRestore(
  renames: Record<string, string>,
  fields: Record<string, MergeFieldAliasRestore>,
  restore: MergeFieldAliasRestore,
  cache: RestoreCache | undefined,
): void {
  if (restore.renames) {
    for (const key of Object.keys(restore.renames)) {
      setOwnRecordValue(renames, key, restore.renames[key]!);
    }
  }
  if (restore.fields) {
    for (const key of Object.keys(restore.fields)) {
      const merged = mergeMergeFieldAliasRestore(
        ownRecordValue(fields, key),
        restore.fields[key],
        cache,
      );
      if (merged != null) {
        setOwnRecordValue(fields, key, merged);
      }
    }
  }
}

function rewriteAliasSelection(
  schema: GraphQLSchema,
  aliasIndex: number,
  parentType: GraphQLType | undefined,
  selectionSet: SelectionSetNode,
  levelUses: Map<string, AliasFieldUse[]>,
  usedNames: Set<string>,
  shared: SharedRewrite | undefined,
): { selectionSet: SelectionSetNode; restore?: MergeFieldAliasRestore } {
  const fragments = shared?.fragments;
  let changed = false;
  const renames: Record<string, string> = {};
  const fields: Record<string, MergeFieldAliasRestore> = {};
  const selections: SelectionNode[] = selectionSet.selections.map(selection => {
    if (selection.kind === Kind.FRAGMENT_SPREAD) {
      const fragment = fragments?.[selection.name.value];
      if (shared == null || fragment == null) {
        return selection;
      }
      const rewritten = rewriteSharedFragment(shared, fragment, aliasIndex, levelUses, () =>
        rewriteAliasSelection(
          schema,
          aliasIndex,
          schema.getType(fragment.typeCondition.name.value),
          fragment.selectionSet,
          levelUses,
          usedNames,
          shared,
        ),
      );
      if (rewritten.restore) {
        changed = true;
        addRestore(renames, fields, rewritten.restore, shared?.restores);
      }
      return rewritten.name === selection.name.value
        ? selection
        : { ...selection, name: { kind: Kind.NAME, value: rewritten.name } };
    }
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      const nextType = selection.typeCondition
        ? schema.getType(selection.typeCondition.name.value)
        : parentType;
      const rewritten = rewriteAliasSelection(
        schema,
        aliasIndex,
        nextType,
        selection.selectionSet,
        levelUses,
        usedNames,
        shared,
      );
      if (rewritten.restore) {
        changed = true;
        addRestore(renames, fields, rewritten.restore, shared?.restores);
      }
      if (rewritten.selectionSet === selection.selectionSet) {
        return selection;
      }
      changed = true;
      return { ...selection, selectionSet: rewritten.selectionSet };
    }
    const responseName = selection.alias?.value ?? selection.name.value;
    const definition = fieldDefinition(parentType, selection.name.value);
    if (selection.name.value !== '__typename' && definition == null) {
      return selection;
    }
    const group = levelUses.get(responseName);
    if (group == null || group.length < 2) {
      if (!selection.selectionSet) {
        return selection;
      }
      const isolated = new Map<string, AliasFieldUse[]>();
      collectAliasFieldUses(
        schema,
        aliasIndex,
        namedOutputType(definition?.type),
        selection.selectionSet,
        isolated,
        fragments,
      );
      if (
        ![...isolated.values()].some(uses =>
          aliasGroupConflicts(schema, uses, fragments, shared?.conflicts),
        )
      ) {
        return selection;
      }
      const nestedNames = new Set<string>();
      responseNamesInSelection(selection.selectionSet, nestedNames, fragments);
      const level = shared ? sharedLevel(shared, isolated, nestedNames) : undefined;
      const nested = rewriteAliasSelection(
        schema,
        aliasIndex,
        namedOutputType(definition?.type),
        selection.selectionSet,
        level?.uses ?? isolated,
        level?.names ?? nestedNames,
        shared,
      );
      if (!nested.restore) {
        return selection;
      }
      changed = true;
      const mergedRestore = mergeMergeFieldAliasRestore(
        ownRecordValue(fields, responseName),
        nested.restore,
        shared?.restores,
      );
      if (mergedRestore != null) {
        setOwnRecordValue(fields, responseName, mergedRestore);
      }
      return { ...selection, selectionSet: nested.selectionSet };
    }
    const topConflict = aliasArgsOrTypesConflict(group);
    if (topConflict) {
      const aliasName = shared
        ? sharedFieldAlias(shared, aliasIndex, responseName, usedNames)
        : allocateFieldAlias(aliasIndex, responseName, usedNames);
      setOwnRecordValue(renames, aliasName, responseName);
      changed = true;
      let nestedSelection = selection.selectionSet;
      if (selection.selectionSet) {
        const isolated = new Map<string, AliasFieldUse[]>();
        collectAliasFieldUses(
          schema,
          aliasIndex,
          namedOutputType(definition?.type),
          selection.selectionSet,
          isolated,
          fragments,
        );
        if (
          [...isolated.values()].some(uses =>
            aliasGroupConflicts(schema, uses, fragments, shared?.conflicts),
          )
        ) {
          const nestedNames = new Set<string>();
          responseNamesInSelection(selection.selectionSet, nestedNames, fragments);
          const level = shared ? sharedLevel(shared, isolated, nestedNames) : undefined;
          const nested = rewriteAliasSelection(
            schema,
            aliasIndex,
            namedOutputType(definition?.type),
            selection.selectionSet,
            level?.uses ?? isolated,
            level?.names ?? nestedNames,
            shared,
          );
          nestedSelection = nested.selectionSet;
          if (nested.restore) {
            const mergedRestore = mergeMergeFieldAliasRestore(
              ownRecordValue(fields, responseName),
              nested.restore,
              shared?.restores,
            );
            if (mergedRestore != null) {
              setOwnRecordValue(fields, responseName, mergedRestore);
            }
          }
        }
      }
      return {
        ...selection,
        alias: { kind: Kind.NAME, value: aliasName },
        selectionSet: nestedSelection,
      };
    }
    if (!selection.selectionSet) {
      return selection;
    }
    const nestedUses = collectNestedAliasUses(schema, group, fragments);
    if (
      ![...nestedUses.values()].some(uses =>
        aliasGroupConflicts(schema, uses, fragments, shared?.conflicts),
      )
    ) {
      return selection;
    }
    const nestedNames = new Set<string>();
    for (const use of group) {
      if (use.field.selectionSet) {
        responseNamesInSelection(use.field.selectionSet, nestedNames, fragments);
      }
    }
    const level = shared ? sharedLevel(shared, nestedUses, nestedNames) : undefined;
    const nested = rewriteAliasSelection(
      schema,
      aliasIndex,
      namedOutputType(definition?.type),
      selection.selectionSet,
      level?.uses ?? nestedUses,
      level?.names ?? nestedNames,
      shared,
    );
    if (nested.selectionSet === selection.selectionSet) {
      return selection;
    }
    changed = true;
    if (nested.restore) {
      const mergedRestore = mergeMergeFieldAliasRestore(
        ownRecordValue(fields, responseName),
        nested.restore,
        shared?.restores,
      );
      if (mergedRestore != null) {
        setOwnRecordValue(fields, responseName, mergedRestore);
      }
    }
    return { ...selection, selectionSet: nested.selectionSet };
  });
  const restore =
    Object.keys(renames).length || Object.keys(fields).length
      ? {
          ...(Object.keys(renames).length ? { renames } : {}),
          ...(Object.keys(fields).length ? { fields } : {}),
        }
      : undefined;
  return {
    selectionSet: changed
      ? ({ kind: Kind.SELECTION_SET, selections } satisfies SelectionSetNode)
      : selectionSet,
    restore,
  };
}

function aliasConflictingMergeFields(
  schema: GraphQLSchema,
  aliases: Array<{ entityTypeName: string; selectionSet: SelectionSetNode }>,
  fragments: MergeFragments | undefined,
): {
  aliases: Array<{ entityTypeName: string; selectionSet: SelectionSetNode }>;
  restores: Array<MergeFieldAliasRestore | undefined>;
} {
  const shared: SharedRewrite | undefined = fragments && {
    fragments,
    rewrites: new WeakMap(),
    levels: new Map(),
    aliases: new WeakMap(),
    conflicts: { ids: new Map(), results: new Map() },
    restores: { ids: new WeakMap(), byContent: new Map(), merges: new WeakMap() },
    next: 0,
  };
  const levelUses = new Map<string, AliasFieldUse[]>();
  const usedNames = new Set<string>();
  for (let i = 0; i < aliases.length; i++) {
    const alias = aliases[i]!;
    collectAliasFieldUses(
      schema,
      i,
      schema.getType(alias.entityTypeName),
      alias.selectionSet,
      levelUses,
      fragments,
    );
    responseNamesInSelection(alias.selectionSet, usedNames, fragments);
  }
  const restores: Array<MergeFieldAliasRestore | undefined> = [];
  const rewritten = aliases.map((alias, index) => {
    const result = rewriteAliasSelection(
      schema,
      index,
      schema.getType(alias.entityTypeName),
      alias.selectionSet,
      levelUses,
      usedNames,
      shared,
    );
    restores.push(result.restore);
    return { entityTypeName: alias.entityTypeName, selectionSet: result.selectionSet };
  });
  return { aliases: rewritten, restores };
}

/**
 * Rename aliased subgraph fields back to the client response keys before merge.
 */
export function restoreMergeFieldAliases(
  value: unknown,
  restore: MergeFieldAliasRestore | undefined,
): void {
  if (restore == null || value == null) {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      restoreMergeFieldAliases(item, restore);
    }
    return;
  }
  if (typeof value !== 'object') {
    return;
  }
  const entity = value as Record<string, unknown>;
  if (restore.renames) {
    for (const aliasName of Object.keys(restore.renames)) {
      if (!Object.prototype.hasOwnProperty.call(entity, aliasName)) {
        continue;
      }
      const clientName = restore.renames[aliasName]!;
      const incoming = entity[aliasName];
      if (clientName !== aliasName && Object.prototype.hasOwnProperty.call(entity, clientName)) {
        setOwnRecordValue(entity, clientName, mergeRestoredComposite(entity[clientName], incoming));
      } else {
        setOwnRecordValue(entity, clientName, incoming);
      }
      if (clientName !== aliasName) {
        delete entity[aliasName];
      }
    }
  }
  if (restore.fields) {
    for (const fieldName of Object.keys(restore.fields)) {
      restoreMergeFieldAliases(entity[fieldName], restore.fields[fieldName]);
    }
  }
}

/** Rewrite a subgraph error path so aliased field names match the client selection. */
export function restoreMergeFieldErrorPath(
  path: ReadonlyArray<string | number>,
  restore: MergeFieldAliasRestore | undefined,
): Array<string | number> {
  if (restore == null) {
    return path.slice();
  }
  const next = path.slice();
  let current: MergeFieldAliasRestore | undefined = restore;
  for (let i = 0; i < next.length; i++) {
    const segment = next[i]!;
    if (typeof segment === 'number') {
      continue;
    }
    if (current == null) {
      continue;
    }
    const renamed =
      current.renames != null && Object.prototype.hasOwnProperty.call(current.renames, segment)
        ? current.renames[segment]
        : undefined;
    const clientName = renamed ?? segment;
    if (renamed != null) {
      next[i] = renamed;
    }
    current =
      current.fields != null &&
      typeof clientName === 'string' &&
      Object.prototype.hasOwnProperty.call(current.fields, clientName)
        ? current.fields[clientName]
        : undefined;
  }
  return next;
}

function mergeFieldSelection(
  schema: GraphQLSchema,
  fieldName: string,
  aliases: Array<{ entityTypeName: string; selectionSet: SelectionSetNode }>,
): SelectionSetNode | null {
  const queryType = schema.getQueryType();
  const field = queryType?.getFields()[fieldName];
  if (!field) {
    return null;
  }
  const namedReturn = getNamedType(field.type);
  const useInline =
    isAbstractType(namedReturn) ||
    aliases.length > 1 ||
    namedReturn.name !== aliases[0]!.entityTypeName;
  if (!useInline) {
    return aliases[0]!.selectionSet;
  }
  return {
    kind: Kind.SELECTION_SET,
    selections: aliases.map(a => ({
      kind: Kind.INLINE_FRAGMENT,
      typeCondition: {
        kind: Kind.NAMED_TYPE,
        name: {
          kind: Kind.NAME,
          value: a.entityTypeName,
        },
      },
      selectionSet: a.selectionSet,
    })),
  };
}

export type BatchedMergeDocumentResult = {
  document: DocumentNode;
  /**
   * Client variables used by the selection (`@include`/`@skip`/field args),
   * excluding the merge-arg variable. Execute binds these from
   * `variableValues` alongside `argsFromKeys`.
   */
  clientVariableNames: readonly string[];
  /**
   * Variable name bound to the merge field argument. Matches the GraphQL
   * argument name unless a client variable already uses that name, in which
   * case a fresh `_stitch_*` name is chosen so client defs/uses stay intact.
   */
  mergeVariableName: string;
  /**
   * Per-alias restores when overlapping fields were aliased inside one merge
   * selection. Absent when the combined selection needed no field aliases.
   */
  fieldAliasRestores?: ReadonlyArray<MergeFieldAliasRestore | undefined>;
};

/**
 * Prebuilt merge node document from MergedTypeConfig + subgraph schema
 * (not federation-hardcoded `_entities` / `representations` / `_Any`).
 * Forwards the client operation name when present (subgraph tracing/logs).
 *
 * When `operation` is provided, client variables referenced by alias
 * selections (e.g. `@include(if: $title)`) are declared on the document so
 * execute can skip Transformer without "Variable $x is not defined".
 */
export function buildBatchedMergeDocument(
  schema: GraphQLSchema,
  entry: BatchedMergeEntry,
  aliases: Array<{ alias?: string; entityTypeName: string; selectionSet: SelectionSetNode }>,
  operationName?: NameNode | string | null,
  operation?: OperationDefinitionNode | null,
  /** Shared fragments that the alias selections spread. Rewritten copies are added to it. */
  fragments?: Record<string, FragmentDefinitionNode>,
): BatchedMergeDocumentResult | null {
  if (!aliases.length) {
    return null;
  }
  const argName = inferMergeArgName(entry.argsFromKeys);
  if (argName == null) {
    return null;
  }
  const queryType = schema.getQueryType();
  const field = queryType?.getFields()[entry.fieldName];
  const argDef = field?.args.find(a => a.name === argName);
  if (!field || !argDef) {
    return null;
  }
  // Alias overlapping fields inside one merge selection when the combined
  // selection would be invalid, such as CartItem.shippingWeightGrams Int!
  // beside Variant.shippingWeightGrams Int. Compatible aliases stay unaliased.
  const rewritten =
    aliases.length > 1 && mergedAliasSelectionInvalid(schema, aliases, fragments)
      ? aliasConflictingMergeFields(schema, aliases, fragments)
      : null;
  const documentAliases = rewritten?.aliases ?? aliases;
  const fieldSelection = mergeFieldSelection(schema, entry.fieldName, documentAliases);
  if (!fieldSelection) {
    return null;
  }
  const usedClientVars = new Set<string>();
  for (const a of aliases) {
    visit(a.selectionSet, {
      Variable(v) {
        usedClientVars.add(v.name.value);
      },
    });
  }
  // Reserve selection uses + every operation-declared name so `_stitch_*`
  // allocation cannot collide with an unused client variable either.
  const reservedVariableNames = new Set(usedClientVars);
  if (operation?.variableDefinitions?.length) {
    for (const def of operation.variableDefinitions) {
      reservedVariableNames.add(def.variable.name.value);
    }
  }
  // GraphQL argument name stays `argName`; pick a free variable name when the
  // client already claims `$argName` (e.g. `@include(if: $representations)`).
  let mergeVariableName = argName;
  if (reservedVariableNames.has(argName)) {
    let i = 0;
    do {
      mergeVariableName = i === 0 ? `_stitch_${argName}` : `_stitch_${argName}_${i}`;
      i++;
    } while (reservedVariableNames.has(mergeVariableName));
  }
  const clientDefs: VariableDefinitionNode[] = [];
  const clientVariableNames: string[] = [];
  if (usedClientVars.size && operation?.variableDefinitions?.length) {
    for (const def of operation.variableDefinitions) {
      const name = def.variable.name.value;
      if (usedClientVars.has(name) && name !== mergeVariableName) {
        clientDefs.push(def);
        clientVariableNames.push(name);
      }
    }
  }
  const nameValue = typeof operationName === 'string' ? operationName : operationName?.value;
  const combinedVariableDefinitions: VariableDefinitionNode[] = [
    {
      kind: Kind.VARIABLE_DEFINITION,
      variable: {
        kind: Kind.VARIABLE,
        name: { kind: Kind.NAME, value: mergeVariableName },
      },
      type: typeToAST(argDef.type),
    },
    ...clientDefs,
  ];
  const combined: BatchedMergeDocumentResult = {
    document: {
      kind: Kind.DOCUMENT,
      definitions: [
        {
          kind: Kind.OPERATION_DEFINITION,
          operation: 'query' as OperationTypeNode,
          name: nameValue ? { kind: Kind.NAME, value: nameValue } : undefined,
          variableDefinitions: combinedVariableDefinitions,
          selectionSet: {
            kind: Kind.SELECTION_SET,
            selections: [
              {
                kind: Kind.FIELD,
                name: { kind: Kind.NAME, value: entry.fieldName },
                arguments: [
                  {
                    kind: Kind.ARGUMENT,
                    name: { kind: Kind.NAME, value: argName },
                    value: {
                      kind: Kind.VARIABLE,
                      name: { kind: Kind.NAME, value: mergeVariableName },
                    },
                  },
                ],
                selectionSet: fieldSelection,
              },
            ],
          },
        },
      ],
    },
    clientVariableNames,
    mergeVariableName,
    ...(rewritten ? { fieldAliasRestores: rewritten.restores } : {}),
  };
  return combined;
}
