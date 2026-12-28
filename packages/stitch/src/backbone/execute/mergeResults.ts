import {
  getNamedType,
  GraphQLError,
  isInterfaceType,
  isObjectType,
  type GraphQLOutputType,
  type GraphQLSchema,
} from 'graphql';
import {
  FIELD_SUBSCHEMA_MAP_SYMBOL as FIELD_SUBSCHEMA_MAP_SYMBOL_IMPORT,
  OBJECT_SUBSCHEMA_SYMBOL as OBJECT_SUBSCHEMA_SYMBOL_IMPORT,
  UNPATHED_ERRORS_SYMBOL as UNPATHED_ERRORS_SYMBOL_IMPORT,
} from '@graphql-tools/delegate';
import type { Subschema } from '@graphql-tools/delegate';
import { CRITICAL_ERROR } from '@graphql-tools/executor';
import {
  isDangerousObjectKey as isDangerousObjectKeyImport,
  mergeDeep as mergeDeepImport,
} from '@graphql-tools/utils';
import type { ExecutionResult } from '@graphql-tools/utils';
import { projectDataToOperation } from '../project/projectData.js';
import { STITCH_KEY_VALUES } from '../stitchKeyAlias.js';
import type { BackboneExecutionContext, StitchKeyInject, StitchTypenameInject } from '../types.js';
import { placeErrorsOnClientFields } from './clientErrors/place.js';
import { liftEmbeddedFieldErrors } from './errors.js';
import { leanMergeEntityIntoParent as leanMergeEntityIntoParentImport } from './leanWire.js';
import {
  copyRuntimeTypenameMeta,
  mergeRuntimeTypenameFrom,
  readRuntimeTypename,
  stampStitchTypenamesFromInjects,
} from './runtimeTypename.js';
import { stampStitchKeysFromSelection as stampStitchKeysFromSelectionImport } from './stitchKeySelection.js';
import { LOCAL_ROOT_LEAF_KEYS } from './symbols.js';

/** Same precedence as mergeDeep: the right side wins unless it is null. */
function mergeStitchKeyValues(left: object | undefined, right: object | undefined, merged: object) {
  const leftKeys = (left as any)?.[STITCH_KEY_VALUES] as Record<string, unknown> | undefined;
  const rightKeys = (right as any)?.[STITCH_KEY_VALUES] as Record<string, unknown> | undefined;
  if (leftKeys == null && rightKeys == null) {
    return;
  }
  const keys: Record<string, unknown> = Object.assign(Object.create(null), leftKeys);
  for (const name in rightKeys) {
    if (keys[name] == null || rightKeys[name] != null) {
      keys[name] = rightKeys[name];
    }
  }
  Object.defineProperty(merged, STITCH_KEY_VALUES, {
    value: keys,
    enumerable: false,
    configurable: true,
    writable: true,
  });
}

/**
 * After mergeDeep rebuilds nested objects without Symbols, restore runtime
 * typename metadata and stamped merge keys from the original left/right trees
 * onto every rebuilt object (including array elements). String keys only —
 * never walk subschema symbol graphs.
 */
function restoreMergedMetaDeep(
  left: unknown,
  right: unknown,
  merged: unknown,
  seen: WeakSet<object> = new WeakSet(),
): void {
  if (merged == null || typeof merged !== 'object') {
    return;
  }
  if (Array.isArray(merged)) {
    const leftArr = Array.isArray(left) ? left : [];
    const rightArr = Array.isArray(right) ? right : [];
    // mergeDeep([a,b], …, respectArrays, respectArrayLength): equal lengths
    // merge by index; unequal lengths concatenate (flat). Match that here.
    const indexAligned = leftArr.length === rightArr.length && merged.length === leftArr.length;
    if (indexAligned) {
      for (let i = 0; i < merged.length; i++) {
        restoreMergedMetaDeep(leftArr[i], rightArr[i], merged[i], seen);
      }
      return;
    }
    if (merged.length === leftArr.length + rightArr.length) {
      for (let i = 0; i < leftArr.length; i++) {
        restoreMergedMetaDeep(leftArr[i], undefined, merged[i], seen);
      }
      for (let i = 0; i < rightArr.length; i++) {
        restoreMergedMetaDeep(undefined, rightArr[i], merged[leftArr.length + i], seen);
      }
      return;
    }
    // Fallback: restore from whichever side has an element at this index.
    for (let i = 0; i < merged.length; i++) {
      restoreMergedMetaDeep(leftArr[i], rightArr[i], merged[i], seen);
    }
    return;
  }
  if (seen.has(merged)) {
    return;
  }
  seen.add(merged);
  const target = merged as Record<string, unknown>;
  if (left != null && typeof left === 'object' && !Array.isArray(left)) {
    mergeRuntimeTypenameFrom(target, left as Record<string, unknown>, undefined, {
      preserveMergedClientTypename: true,
    });
  }
  if (right != null && typeof right === 'object' && !Array.isArray(right)) {
    mergeRuntimeTypenameFrom(target, right as Record<string, unknown>, undefined, {
      preserveMergedClientTypename: true,
    });
  }
  const leftObj =
    left != null && typeof left === 'object' && !Array.isArray(left)
      ? (left as Record<string, unknown>)
      : undefined;
  const rightObj =
    right != null && typeof right === 'object' && !Array.isArray(right)
      ? (right as Record<string, unknown>)
      : undefined;
  if (merged !== left && merged !== right) {
    mergeStitchKeyValues(leftObj, rightObj, merged);
  }
  for (const key of Object.keys(target)) {
    if (isDangerousObjectKey(key)) {
      continue;
    }
    const child = target[key];
    if (child != null && typeof child === 'object') {
      restoreMergedMetaDeep(leftObj?.[key], rightObj?.[key], child, seen);
    }
  }
}

const FIELD_SUBSCHEMA_MAP_SYMBOL = FIELD_SUBSCHEMA_MAP_SYMBOL_IMPORT;
const OBJECT_SUBSCHEMA_SYMBOL = OBJECT_SUBSCHEMA_SYMBOL_IMPORT;
const UNPATHED_ERRORS_SYMBOL = UNPATHED_ERRORS_SYMBOL_IMPORT;
const isDangerousObjectKey = isDangerousObjectKeyImport;
const mergeDeep = mergeDeepImport;
const stampStitchKeysFromSelection = stampStitchKeysFromSelectionImport;
const leanMergeEntityIntoParent = leanMergeEntityIntoParentImport;

/** Stamp subschema symbols without Object.defineProperties. */
export function stampSubschema(
  object: Record<string, any>,
  subschema: Subschema,
  errors?: readonly any[],
  /**
   * Direct wire path: skip symbol maps when there are no unpathed errors to
   * attach (wire projection does not read ExternalObject annotations).
   */
  skipWhenWire = false,
): void {
  // Always keep OBJECT_SUBSCHEMA provenance so wire projection can tell
  // subgraph leaves from local values (scalars/enums included). Skipping the
  // map allocations below must not drop that signal.
  (object as any)[OBJECT_SUBSCHEMA_SYMBOL] = subschema;
  if (skipWhenWire && !errors?.length) {
    return;
  }
  if ((object as any)[FIELD_SUBSCHEMA_MAP_SYMBOL] == null) {
    // Per-object map: mergeFields writes responseKey -> subschema entries.
    (object as any)[FIELD_SUBSCHEMA_MAP_SYMBOL] = Object.create(null);
  }
  if ((object as any)[UNPATHED_ERRORS_SYMBOL] == null) {
    (object as any)[UNPATHED_ERRORS_SYMBOL] = errors?.length ? [...errors] : [];
  } else if (errors?.length) {
    (object as any)[UNPATHED_ERRORS_SYMBOL] = [...errors];
  }
}

/**
 * Concrete root/list payloads omit planner-injected `__typename` in the outbound
 * query; stamp the known object type so later entity nodes can match parents.
 */
export function stampConcreteTypename(value: any, returnType: GraphQLOutputType): void {
  const named = getNamedType(returnType);
  if (!isObjectType(named)) {
    return;
  }
  if (value == null) {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      stampConcreteTypename(item, named);
    }
    return;
  }
  if (typeof value === 'object' && value.__typename == null) {
    value.__typename = named.name;
  }
}

/** After plan execute: fill missing nullable roots with null; bubble non-null. */
export function finalizeRootResult(ctx: BackboneExecutionContext): ExecutionResult {
  // Lean wire sticky path (Exp-style): bag is already the result, no error /
  // symbol / finalizeRootFields traffic — project in place and return.
  if (
    ctx.wireFinalResult &&
    ctx.leanWire === true &&
    ctx.errors.length === 0 &&
    !ctx.hasEmbeddedErrors
  ) {
    const result: ExecutionResult = { data: ctx.data };
    const wireProjection = ctx.wireProjection;
    if (wireProjection != null && result.data != null && typeof result.data === 'object') {
      projectDataToOperation(
        ctx.schema,
        ctx.operation,
        ctx.fragments,
        ctx.variableValues,
        result,
        ctx.contextValue,
        wireProjection.preserveLocalRootLeaves,
        ctx.projectionExecutionRoot ?? ctx.rootValue,
        wireProjection.projection,
        ctx.variableCoercers,
        wireProjection.inPlace,
      );
    }
    return result;
  }

  // Wire path: mutate the execute bag in place (no symbol preserve / spread).
  // Root-proxy still shallow-copies so ExternalObject symbols survive.
  const data: Record<string, any> = ctx.wireFinalResult
    ? (ctx.data as Record<string, any>)
    : { ...ctx.data };
  let nullWhole = false;

  const finalizeRootFields = ctx.finalizeRootFields;
  if (finalizeRootFields != null) {
    const hasErrors = ctx.errors.length > 0;
    for (const field of finalizeRootFields) {
      const responseKey = field.responseKey;
      const hasFieldError =
        hasErrors &&
        ctx.errors.some(e => {
          const path = (e as GraphQLError).path;
          return !path?.length || path[0] === responseKey;
        });
      const missing = !(responseKey in data) || data[responseKey] === undefined;
      if (missing && hasFieldError) {
        if (!field.nullable) {
          nullWhole = true;
        } else {
          data[responseKey] = null;
        }
      } else if (data[responseKey] === null && !field.nullable) {
        nullWhole = true;
      }
    }
  }

  // Preserve symbols `{ ...ctx.data }` drops (local-leaf keys + Fetch subschema).
  const localLeafKeys = (ctx.data as any)[LOCAL_ROOT_LEAF_KEYS] as Set<string> | undefined;
  if (localLeafKeys?.size) {
    Object.defineProperty(data, LOCAL_ROOT_LEAF_KEYS, {
      value: localLeafKeys,
      enumerable: false,
      configurable: true,
      writable: true,
    });
  }
  if (Object.prototype.hasOwnProperty.call(ctx.data, OBJECT_SUBSCHEMA_SYMBOL)) {
    (data as any)[OBJECT_SUBSCHEMA_SYMBOL] = (ctx.data as any)[OBJECT_SUBSCHEMA_SYMBOL];
  }
  if (Object.prototype.hasOwnProperty.call(ctx.data, FIELD_SUBSCHEMA_MAP_SYMBOL)) {
    (data as any)[FIELD_SUBSCHEMA_MAP_SYMBOL] = (ctx.data as any)[FIELD_SUBSCHEMA_MAP_SYMBOL];
  }
  if (Object.prototype.hasOwnProperty.call(ctx.data, UNPATHED_ERRORS_SYMBOL)) {
    (data as any)[UNPATHED_ERRORS_SYMBOL] = (ctx.data as any)[UNPATHED_ERRORS_SYMBOL];
  }

  // Root-proxy execute leaves merge-resolver GraphQLError leaves in the tree.
  // Lift them before projection so graphql-js can report the original error.
  if (data != null && typeof data === 'object') {
    const lifted: Error[] = [];
    // Root fields can share fetched objects.
    const seen = new WeakSet<object>();
    const liftedByObject = new Map<object, { errors: Error[]; depth: number }>();
    for (const key of Object.keys(data)) {
      const rootValue = data[key];
      if (rootValue instanceof Error) {
        lifted.push(
          rootValue instanceof GraphQLError
            ? new GraphQLError(rootValue.message, {
                originalError: rootValue.originalError ?? rootValue,
                nodes: rootValue.nodes,
                source: rootValue.source,
                positions: rootValue.positions,
                path: [key],
                extensions: rootValue.extensions,
              })
            : new GraphQLError(rootValue.message, {
                originalError: rootValue,
                path: [key],
              }),
        );
        data[key] = null;
      } else {
        liftEmbeddedFieldErrors(rootValue, [key], lifted, seen, liftedByObject);
      }
    }
    if (lifted.length) {
      const reported = new Set(
        ctx.errors.map(
          error =>
            `${(error as GraphQLError).message}\0${((error as GraphQLError).path ?? []).join('.')}`,
        ),
      );
      for (const error of lifted) {
        const gqlError = error as GraphQLError;
        const dedupeKey = `${gqlError.message}\0${(gqlError.path ?? []).join('.')}`;
        if (reported.has(dedupeKey)) {
          continue;
        }
        reported.add(dedupeKey);
        ctx.errors.push(gqlError);
      }
    }
  }

  const result: ExecutionResult = {};
  // Direct executor clients need `data: null` when a non-null root fails.
  // Root proxies must keep sibling root values so graphql-js can still run the
  // failing field and report that field's subgraph error.
  if (nullWhole && ctx.wireFinalResult) {
    result.data = null;
  } else if (Object.keys(data).length || localLeafKeys?.size) {
    result.data = data;
  } else if (!ctx.errors.length) {
    // All root fields skipped via @skip/@include Condition - graphql-js
    // still returns an empty data object.
    result.data = {};
  }
  if (ctx.errors.length) {
    // CRITICAL_ERROR is an internal invariant (e.g. planner Island /
    // corrupted key). When the path still has an object (even empty), do not
    // leak it - classic never surfaced these next to successful data.
    const clientErrors = placeErrorsOnClientFields(ctx, data).filter(error => {
      if (!(error as GraphQLError).extensions?.[CRITICAL_ERROR]) {
        return true;
      }
      const key = (error as GraphQLError).path?.[0];
      return key == null || data[key as string] == null;
    });
    if (clientErrors.length) {
      result.errors = clientErrors as any;
    }
  }
  // Client projection runs here with the same variable bag execute used.
  // No result-symbol handoff: publish flush also happens in executeQueryPlan.
  const wireProjection = ctx.wireProjection;
  if (wireProjection != null && result.data != null && typeof result.data === 'object') {
    projectDataToOperation(
      ctx.schema,
      ctx.operation,
      ctx.fragments,
      ctx.variableValues,
      result,
      ctx.contextValue,
      wireProjection.preserveLocalRootLeaves,
      ctx.projectionExecutionRoot ?? ctx.rootValue,
      wireProjection.projection,
      ctx.variableCoercers,
      wireProjection.inPlace,
    );
  }

  return result;
}

/**
 * Deep-annotate a Fetch payload once so nested objects carry
 * OBJECT_SUBSCHEMA_SYMBOL for later entity nodes. `seen` breaks cycles
 * (shared/cow nodes after harvest or merge) — many-plans Node trees
 * otherwise blow the stack in annotateValue.
 */
export function annotateValue(
  value: any,
  errors: readonly any[],
  subschema: Subschema,
  seen: WeakSet<object> = new WeakSet(),
  /**
   * When true (direct wire result), stamp this composite only and skip
   * FIELD_SUBSCHEMA_MAP / deep walks. Nested wire leaves inherit subgraph
   * provenance via projection `fromSubgraph` threading (not per-node stamps).
   * Full deep annotation remains for non-wire / error-carrying payloads.
   */
  skipDeep = false,
): any {
  if (value == null || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return value;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      annotateValue(value[i], errors, subschema, seen, skipDeep);
    }
    return value;
  }
  stampSubschema(value, subschema, errors, skipDeep);
  if (skipDeep) {
    return value;
  }
  for (const key of Object.keys(value)) {
    const child = value[key];
    if (child != null && typeof child === 'object') {
      annotateValue(child, [], subschema, seen, skipDeep);
    }
  }
  return value;
}

/**
 * Prefer concrete object __typename over @interfaceObject interface names.
 */
export function resolveMergedTypename(
  priorTypename: string | undefined,
  resultTypename: string | undefined,
  schema: GraphQLSchema,
): string | undefined {
  if (!resultTypename) {
    return priorTypename;
  }
  if (!priorTypename || priorTypename === resultTypename) {
    return resultTypename;
  }
  const priorType = schema.getType(priorTypename);
  const resultType = schema.getType(resultTypename);
  if (isObjectType(priorType) && isInterfaceType(resultType)) {
    return priorTypename;
  }
  if (isInterfaceType(priorType) && isObjectType(resultType)) {
    return resultTypename;
  }
  return resultTypename;
}

/**
 * Shareable-list entity follow-ups (partial-union-complex): index-merging
 * `[Common, OnlyA]` with `[Common, OnlyB]` flips typenames. Prefer the
 * already-resolved list — keep parent length, and on conflicting __typename
 * keep the first-writer object.
 */
export function mergeShareableArrays(existing: any[], incoming: any[]): any[] {
  const out: any[] = new Array(existing.length);
  for (let i = 0; i < existing.length; i++) {
    const left = existing[i];
    const right = incoming[i];
    if (right == null) {
      out[i] = left;
      continue;
    }
    if (left == null) {
      out[i] = right;
      continue;
    }
    // Exclusive union members (OnlyA ↔ OnlyB): keep first-writer. Do not apply
    // this to entity nodes — interfaceObject returns the interface name while the
    // parent may already carry a concrete __typename (Store vs Location).
    if (
      left != null &&
      right != null &&
      typeof left === 'object' &&
      typeof right === 'object' &&
      !Array.isArray(left) &&
      !Array.isArray(right)
    ) {
      const lt = readRuntimeTypename(left as Record<string, unknown>);
      const rt = readRuntimeTypename(right as Record<string, unknown>);
      if (lt != null && rt != null && lt !== rt) {
        out[i] = left;
        continue;
      }
    }
    out[i] = mergeEntityValues(left, right);
  }
  return out;
}

/** Deep-merge entity payloads while protecting first-writer shareable lists. */
export function mergeEntityValues(existing: any, incoming: any): any {
  if (existing == null) {
    return incoming;
  }
  if (incoming == null) {
    return existing;
  }
  if (Array.isArray(existing) && Array.isArray(incoming)) {
    return existing.length ? mergeShareableArrays(existing, incoming) : incoming;
  }
  if (
    typeof existing === 'object' &&
    typeof incoming === 'object' &&
    !Array.isArray(existing) &&
    !Array.isArray(incoming)
  ) {
    // Cast through Record — after `typeof === 'object'`, indexing the narrowed
    // `object` type with Object.keys strings hits TS2538 (symbol index).
    const left = existing as Record<string, any>;
    const right = incoming as Record<string, any>;
    const out: Record<string, any> = { ...left };
    copyRuntimeTypenameMeta(left, out);
    mergeEntityValuesInPlace(out, right);
    return out;
  }
  return incoming;
}

/**
 * Mutate `left` with deep-merged fields from `right` (shareable-list aware).
 * Used by {@link mergeEntityIntoParentOne} on the overlapping-key path so we
 * do not allocate `{ ...parent }` + Object.assign per nested entity.
 */
function mergeEntityValuesInPlace(left: Record<string, any>, right: Record<string, any>): void {
  const lt = readRuntimeTypename(left);
  const rt = readRuntimeTypename(right);
  for (const key of Object.keys(right)) {
    if (isDangerousObjectKey(key)) {
      continue;
    }
    if (key === '__typename') {
      continue;
    }
    const lv = left[key];
    const rv = right[key];
    if (lv == null) {
      left[key] = rv;
      continue;
    }
    if (rv == null) {
      continue;
    }
    if (Array.isArray(lv) && Array.isArray(rv)) {
      left[key] = lv.length ? mergeShareableArrays(lv, rv) : rv;
      continue;
    }
    if (
      typeof lv === 'object' &&
      typeof rv === 'object' &&
      !Array.isArray(lv) &&
      !Array.isArray(rv)
    ) {
      mergeEntityValuesInPlace(lv as Record<string, any>, rv as Record<string, any>);
      continue;
    }
    left[key] = mergeEntityValues(lv, rv);
  }
  // Prefer an already-resolved concrete typename over interfaceObject; keep
  // any client-owned enumerable `__typename` from `right`.
  mergeRuntimeTypenameFrom(left, right, lt != null ? lt : rt);
}

/**
 * Light entity merge - Hive `mergeFlattenEntities`:
 * `Object.assign(target, mergeDeep([target, entity]))` for nested payloads;
 * leaf-only nodes skip mergeDeep and assign fields directly.
 *
 * When `ctx.entityForks` lists forks of `parent` (contextual nodes), the same
 * resolver payload is merged into every reachable fork — including chains
 * (`bag0 → bag1 → bag2`) so a delayed ordinary Fetch that captured `bag0`
 * still updates the live clone.
 */
export function mergeEntityIntoParent(
  parent: Record<string, any>,
  resolverResult: Record<string, any>,
  schema: GraphQLSchema,
  subschema: Subschema,
  ctx?: BackboneExecutionContext,
  stitchKeyInjects?: readonly StitchKeyInject[],
  stitchTypenameInjects?: readonly StitchTypenameInject[],
): void {
  // Promote plan-compiled private typename aliases before merge so lean /
  // classic paths read RUNTIME_TYPENAME instead of a client-owned key.
  stampStitchTypenamesFromInjects(resolverResult, stitchTypenameInjects, schema);
  // Lean wire + concrete entity: lean-schedule single-pass assign. Abstract
  // (interface/union) parents keep classic merge for typename / shareable-list.
  if (ctx?.leanWire === true) {
    const typeName = readRuntimeTypename(parent) ?? readRuntimeTypename(resolverResult);
    const named = typeName != null ? schema.getType(typeName) : undefined;
    if (named != null && isObjectType(named)) {
      leanMergeEntityIntoParent(parent, resolverResult, subschema, (prior, next) =>
        resolveMergedTypename(prior, next, schema),
      );
      if (stitchKeyInjects != null) {
        stampStitchKeysFromSelection(parent, stitchKeyInjects, schema);
      }
      const forksMap = ctx.entityForks;
      if (!forksMap) {
        return;
      }
      const seen = new Set<Record<string, any>>([parent]);
      const queue = [...(forksMap.get(parent) ?? [])];
      while (queue.length) {
        const fork = queue.shift()!;
        if (seen.has(fork)) {
          continue;
        }
        seen.add(fork);
        leanMergeEntityIntoParent(fork, resolverResult, subschema, (prior, next) =>
          resolveMergedTypename(prior, next, schema),
        );
        if (stitchKeyInjects != null) {
          stampStitchKeysFromSelection(fork, stitchKeyInjects, schema);
        }
        const nextForks = forksMap.get(fork);
        if (nextForks?.length) {
          queue.push(...nextForks);
        }
      }
      return;
    }
  }
  const skipDeep = ctx?.wireFinalResult === true;
  mergeEntityIntoParentOne(parent, resolverResult, schema, subschema, skipDeep);
  if (stitchKeyInjects != null) {
    stampStitchKeysFromSelection(parent, stitchKeyInjects, schema);
  }
  const forksMap = ctx?.entityForks;
  if (!forksMap) {
    return;
  }
  const seen = new Set<Record<string, any>>([parent]);
  const queue = [...(forksMap.get(parent) ?? [])];
  while (queue.length) {
    const fork = queue.shift()!;
    if (seen.has(fork)) {
      continue;
    }
    seen.add(fork);
    mergeEntityIntoParentOne(fork, resolverResult, schema, subschema, skipDeep);
    if (stitchKeyInjects != null) {
      stampStitchKeysFromSelection(fork, stitchKeyInjects, schema);
    }
    const next = forksMap.get(fork);
    if (next?.length) {
      queue.push(...next);
    }
  }
}

export function mergeEntityIntoParentOne(
  parent: Record<string, any>,
  resolverResult: Record<string, any>,
  schema: GraphQLSchema,
  subschema: Subschema,
  skipDeep = false,
): void {
  let hasNested = false;
  for (const key in resolverResult) {
    if (key === '__typename') {
      continue;
    }
    const v = resolverResult[key];
    if (v != null && typeof v === 'object') {
      hasNested = true;
      break;
    }
  }
  const priorTypename = readRuntimeTypename(parent);
  const resultTypename = readRuntimeTypename(resolverResult);
  if (!hasNested) {
    for (const key in resolverResult) {
      if (isDangerousObjectKey(key) || key === '__typename') {
        continue;
      }
      const next = resolverResult[key];
      const prior = parent[key];
      // Another subgraph already filled this object; a null adds nothing to it.
      if (next == null && prior != null && typeof prior === 'object') {
        continue;
      }
      parent[key] = next;
    }
    mergeRuntimeTypenameFrom(
      parent,
      resolverResult,
      resolveMergedTypename(priorTypename, resultTypename, schema),
    );
    stampSubschema(parent, subschema, undefined, skipDeep);
    return;
  }
  // Nested payloads: when no own-key overlap (aside from __typename), assign in
  // place — avoids `{ ...parent }` + Object.assign on every REVIEWS merge into
  // parents that only hold identity leaves from an earlier hop.
  let keyOverlap = false;
  for (const key in resolverResult) {
    if (key === '__typename' || isDangerousObjectKey(key)) {
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(parent, key)) {
      keyOverlap = true;
      break;
    }
  }
  if (!keyOverlap) {
    for (const key in resolverResult) {
      if (isDangerousObjectKey(key) || key === '__typename') {
        continue;
      }
      parent[key] = resolverResult[key];
    }
    mergeRuntimeTypenameFrom(
      parent,
      resolverResult,
      resolveMergedTypename(priorTypename, resultTypename, schema),
    );
    stampSubschema(parent, subschema, undefined, skipDeep);
    if (skipDeep) {
      return;
    }
    for (const key in resolverResult) {
      if (key === '__typename') {
        continue;
      }
      const v = parent[key];
      if (v != null && typeof v === 'object') {
        annotateValue(v, [], subschema);
      }
    }
    return;
  }
  // Overlapping keys: first-writer shareable lists + in-place deep merge
  // (avoid `{ ...parent }` + Object.assign that flips OnlyA ↔ OnlyB).
  mergeEntityValuesInPlace(parent, resolverResult);
  mergeRuntimeTypenameFrom(
    parent,
    resolverResult,
    resolveMergedTypename(priorTypename, resultTypename, schema),
  );
  stampSubschema(parent, subschema, undefined, skipDeep);
  // Annotate fresh nested objects from the node so later entity nodes can find
  // OBJECT_SUBSCHEMA_SYMBOL on children (root-proxy / full project only).
  if (skipDeep) {
    return;
  }
  for (const key in resolverResult) {
    if (key === '__typename') {
      continue;
    }
    const v = parent[key];
    if (v != null && typeof v === 'object') {
      annotateValue(v, [], subschema);
    }
  }
}

/**
 * True when `existing` already has an own key that `incoming` does not.
 * A key-only subgraph payload is a subset of the owning subgraph payload.
 */
function existingHasKeysMissingFrom(
  existing: Record<string, any>,
  incoming: Record<string, any>,
): boolean {
  for (const key in existing) {
    if (!Object.prototype.hasOwnProperty.call(existing, key)) {
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(incoming, key)) {
      return true;
    }
  }
  return false;
}

/**
 * True when every own incoming key is already present on `existing`.
 * Partial overlap such as `{id, left}` then `{id, right}` adds a field, so
 * incoming scalars stay eligible to replace the earlier payload.
 */
function incomingAddsNoFields(
  existing: Record<string, any>,
  incoming: Record<string, any>,
): boolean {
  for (const key of Object.keys(incoming)) {
    if (key === '__typename') {
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(existing, key)) {
      return false;
    }
  }
  return true;
}

/**
 * When the incoming root payload adds no fields, keep scalars already written
 * by a richer earlier payload. The non-owning subgraph can return a shareable
 * `id` that does not match the entity the owning subgraph resolved.
 */
function keepExistingScalarsWhenIncomingAddsNothing(
  existing: Record<string, any>,
  incoming: Record<string, any>,
  merged: Record<string, any>,
): void {
  if (
    !incomingAddsNoFields(existing, incoming) ||
    !existingHasKeysMissingFrom(existing, incoming)
  ) {
    return;
  }
  for (const key of Object.keys(incoming)) {
    if (!Object.prototype.hasOwnProperty.call(existing, key)) {
      continue;
    }
    const prior = existing[key];
    const next = incoming[key];
    if (prior == null || next == null) {
      continue;
    }
    if (typeof prior === 'object' || typeof next === 'object') {
      continue;
    }
    merged[key] = prior;
  }
  const priorKeys = (existing as any)[STITCH_KEY_VALUES] as Record<string, unknown> | undefined;
  for (const name in priorKeys) {
    if (priorKeys[name] != null) {
      (merged as any)[STITCH_KEY_VALUES][name] = priorKeys[name];
    }
  }
}

/**
 * Merge Parallel shared-root Fetch results into one object/list. Preserves
 * external-object symbols from the left-hand side when both sides are objects.
 */
export function mergeRootValues(existing: any, incoming: any): any {
  if (existing == null) {
    return incoming;
  }
  if (incoming == null) {
    return existing;
  }
  if (Array.isArray(existing) && Array.isArray(incoming)) {
    const len = Math.max(existing.length, incoming.length);
    const out: any[] = new Array(len);
    for (let i = 0; i < len; i++) {
      out[i] = mergeRootValues(existing[i], incoming[i]);
    }
    return out;
  }
  if (
    typeof existing === 'object' &&
    typeof incoming === 'object' &&
    !Array.isArray(existing) &&
    !Array.isArray(incoming)
  ) {
    // mergeDeep drops non-enumerable symbols unless asked; shared-root Parallel
    // must keep ExternalObject annotations so alias-aware gateway resolvers run.
    // Do not merge symbols via mergeDeep — Subschema graphs are cyclic.
    const merged = mergeDeep([existing, incoming], false, true, true);
    if (merged && typeof merged === 'object') {
      // Reconcile runtime / client-owned typename metadata from the originals
      // (never use merged.__typename to decide). Walk nested rebuilds too.
      restoreMergedMetaDeep(existing, incoming, merged);
      const sourceSub =
        (existing as any)[OBJECT_SUBSCHEMA_SYMBOL] ?? (incoming as any)[OBJECT_SUBSCHEMA_SYMBOL];
      if (sourceSub) {
        const leftErrors = (existing as any)[UNPATHED_ERRORS_SYMBOL] as any[] | undefined;
        const rightErrors = (incoming as any)[UNPATHED_ERRORS_SYMBOL] as any[] | undefined;
        const errors =
          leftErrors?.length || rightErrors?.length
            ? [...(leftErrors ?? []), ...(rightErrors ?? [])]
            : [];
        stampSubschema(merged, sourceSub, errors);
      } else if ((merged as any)[UNPATHED_ERRORS_SYMBOL] == null) {
        // Still mark as external so defaultMergedResolver reads alias keys.
        (merged as any)[UNPATHED_ERRORS_SYMBOL] = [];
      }
      const leftMap = (existing as any)[FIELD_SUBSCHEMA_MAP_SYMBOL];
      const rightMap = (incoming as any)[FIELD_SUBSCHEMA_MAP_SYMBOL];
      if (leftMap || rightMap) {
        (merged as any)[FIELD_SUBSCHEMA_MAP_SYMBOL] = {
          ...rightMap,
          ...leftMap,
        };
      }
      keepExistingScalarsWhenIncomingAddsNothing(existing, incoming, merged);
    }
    return merged;
  }
  return incoming;
}
