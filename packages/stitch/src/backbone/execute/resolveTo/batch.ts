import {
  getArgumentValues,
  GraphQLError,
  isInterfaceType,
  isObjectType,
  OperationTypeNode,
  type FieldNode,
  type GraphQLOutputType,
} from 'graphql';
import { delegateToSchema } from '@graphql-tools/delegate';
import { getDefinedRootType, isDangerousObjectKey, relocatedError } from '@graphql-tools/utils';
import { handleMaybePromise, isPromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import { asGetArgumentValuesVariables } from '../../../variableValues.js';
import {
  collectEntitiesWithAncestorsAtPath,
  collectUsedVariableNames,
  deepSetPath,
  ensureUsedVariableValues,
  errorFromFetchThrow,
  errorPathSuffixUnder,
  isGraphQLErrorLike,
  isLeafOutputType,
  maybeAbortMutationAfterNullifiedRoot,
  mergeRootValues,
  parentMatchesIslandType,
  responsePathFromSegments,
} from '../../executeStitchPlan.js';
import { evaluateResolveToArgValue, templatesNeedFieldArgs } from '../../plan/resolveTo/args.js';
import {
  applyResolveToJsonSelection,
  batchFieldPathsFromJsonSelection,
  isResolveToDottedResultSelection,
  resolveToJsonSelectionsNeedFieldArgs,
  resolveToJsonSourceArgsUsesBatch,
} from '../../plan/resolveTo/jsonSelection.js';
import { isPlanResolvedField, markPlanResolvedField } from '../../planResolvedFields.js';
import type { BackboneExecutionContext, StitchPlanNode } from '../../types.js';
import { defineDataProperty } from '../hydrateEventPayload.js';
import { parentAndAncestorsMatchTypeGuards } from '../typeGuards.js';
import {
  coerceProjectedResolveToLeaf,
  extractResolveToResult,
  extractResolveToResultFromSelection,
  parseResolveToResultSegments,
  prepareResolveToWriteValue,
  resolveToHopReturnType,
} from './write.js';

/**
 * Peel `$.rows { … }` / `$root.rows { … }` envelope selections so valueKeyField
 * can read keys from each row before the body mapping renames or drops them.
 */
export function peelJsonResultSelectionListEnvelope(
  raw: unknown,
  resultSelection: string,
): { rows: any[]; body: string } | undefined {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const sel = resultSelection.trim();
  const match =
    /^\$\.([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)\s*\{([\s\S]*)\}\s*$/.exec(sel) ||
    /^\$root\.([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)\s*\{([\s\S]*)\}\s*$/.exec(sel);
  if (!match) {
    return undefined;
  }
  const list = deepGetPath(raw, match[1]!);
  if (!Array.isArray(list)) {
    return undefined;
  }
  return { rows: list, body: match[2]!.trim() };
}

export function deepGetPath(obj: any, path: string): any {
  // Same dot/bracket segments as plan-time valueKeyField / result path parsing.
  const parts = parseResolveToResultSegments(path);
  let cur: any = obj;
  for (const seg of parts) {
    // Reject `__proto__` / `constructor` / `prototype` (CodeQL / pollution).
    if (cur == null || isDangerousObjectKey(seg)) {
      return undefined;
    }
    // Numeric segments index arrays; otherwise property access.
    if (Array.isArray(cur) && /^\d+$/.test(seg)) {
      cur = cur[Number(seg)];
    } else {
      cur = cur[seg];
    }
  }
  return cur;
}

/** Clone plain args without JSON round-trip (preserves BigInt / Date / custom scalars). */
export function clonePlainBatchArgs(value: any): any {
  if (value == null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    // Index walk + own length so Proxies that project parent `map`/`length`
    // (e.g. stitch `$batch` retained in mapped args) do not break cloning.
    const desc = Object.getOwnPropertyDescriptor(value, 'length');
    const n = desc && typeof desc.value === 'number' ? desc.value : 0;
    const out: any[] = new Array(n);
    for (let i = 0; i < n; i++) {
      out[i] = clonePlainBatchArgs(value[i]);
    }
    return out;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return value;
  }
  const out: { [k: string]: any } = Object.create(null);
  for (const key of Object.keys(value as object)) {
    out[key] = clonePlainBatchArgs((value as { [k: string]: any })[key]);
  }
  return out;
}

/**
 * Dedupe identity for JSON `$batch` parents: every `$batch.path` field the
 * selection reads, so parents that share the join key but differ on another
 * mapped field (e.g. locale) stay separate through args mapping and fan-out.
 */
export function jsonBatchParentIdentity(
  keySource: Record<string, any>,
  keyField: string | undefined,
  sourceArgsJsonSelection: string | undefined,
): unknown {
  const paths = batchFieldPathsFromJsonSelection(sourceArgsJsonSelection);
  if (paths.length > 1) {
    const parts: Record<string, unknown> = Object.create(null);
    for (const path of paths) {
      parts[path] = deepGetPath(keySource, path);
    }
    return parts;
  }
  if (paths.length === 1) {
    return deepGetPath(keySource, paths[0]!);
  }
  return keyField ? deepGetPath(keySource, keyField) : keySource;
}

/** Stable group key for evaluated extra args without requiring lossless JSON. */
export function stableBatchArgsIdentity(value: unknown): string {
  return JSON.stringify(value, (_key, v) => {
    if (typeof v === 'bigint') {
      return `\0bigint:${v}`;
    }
    if (v instanceof Date) {
      return `\0date:${v.toISOString()}`;
    }
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const record = v as Record<string, unknown>;
      const sorted: Record<string, unknown> = Object.create(null);
      for (const k of Object.keys(record).sort()) {
        sorted[k] = record[k];
      }
      return sorted;
    }
    return v;
  });
}

/**
 * Like harvestEmbeddedErrors, but always repaths GraphQLError leaves to the
 * mapped parent path (batch packed paths from the first parent are wrong for
 * later parents / shared keys).
 */
export function harvestBatchResolveToErrors(
  value: any,
  path: ReadonlyArray<string | number>,
  errors: Error[],
  seen: WeakSet<object> = new WeakSet(),
  /** Consumed `@resolveTo(result:)` segments; strip before suffix fallback. */
  resultPathSegments?: readonly string[],
): any {
  if (value == null) {
    return value;
  }
  if (value instanceof Error) {
    if (value instanceof GraphQLError) {
      // Keep the failing-field suffix (e.g. profile.name → name) under the
      // mapped parent path; do not collapse to only the nullable ancestor.
      const suffix = errorPathSuffixUnder(value.path, path, resultPathSegments);
      errors.push(relocatedError(value, [...path, ...suffix] as Array<string | number>));
    } else {
      errors.push(
        new GraphQLError(value.message, {
          originalError: value,
          path: path as ReadonlyArray<string | number>,
        }),
      );
    }
    return null;
  }
  if (typeof value === 'object') {
    // Stack-only cycle guard: shared records at different response positions
    // must each harvest their own errors (e.g. `[shared, shared]`).
    if (seen.has(value)) {
      return value;
    }
    seen.add(value);
  }
  try {
    if (Array.isArray(value)) {
      let out: any[] | null = null;
      for (let i = 0; i < value.length; i++) {
        const next = harvestBatchResolveToErrors(
          value[i],
          [...path, i] as Array<string | number>,
          errors,
          seen,
          resultPathSegments,
        );
        if (next !== value[i]) {
          if (!out) {
            out = value.slice();
          }
          out[i] = next;
        }
      }
      return out ?? value;
    }
    if (typeof value === 'object') {
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) {
        return value;
      }
      let out: Record<string, any> | null = null;
      for (const key of Object.keys(value as object)) {
        const next = harvestBatchResolveToErrors(
          value[key],
          [...path, key] as Array<string | number>,
          errors,
          seen,
          resultPathSegments,
        );
        if (next !== value[key]) {
          if (!out) {
            out = Object.assign(Object.create(null), value) as Record<string, any>;
          }
          out[key] = next;
        }
      }
      return out ?? value;
    }
    return value;
  } finally {
    if (typeof value === 'object' && value != null) {
      seen.delete(value);
    }
  }
}

/**
 * `@resolveTo` keysArg/keyField batch: one subgraph root-field call for all
 * parents, then write `responseKey` (optional valueKeyField / resultPath).
 */
export function executeResolveToBatchFetch(
  node: Extract<StitchPlanNode, { kind: 'BatchFetch' }>,
  ctx: BackboneExecutionContext,
): MaybePromise<void> {
  const batch = node.resolveToBatch!;
  const {
    responseKey,
    keyField,
    keysArg,
    valueKeyField,
    listReturnType,
    resultPath,
    resultSelection,
    rootField: sourceField,
    operation: sourceOperation,
    additionalArgTemplates,
    additionalArgsJsonSelection,
    sourceArgsJsonSelection,
    parentTypeName,
  } = batch;
  const declaringTypeName = parentTypeName ?? node.aliases[0]?.entityTypeName;
  const declaringType = declaringTypeName ? ctx.schema.getType(declaringTypeName) : undefined;
  // One entry per unique parent; keep every gateway path so errors fan out
  // when the same object appears at multiple list indices (parity with resolveToWrite).
  const parentsWithPaths: Array<{
    parent: Record<string, any>;
    gatewayPaths: Array<Array<string | number>>;
  }> = [];
  const byParent = new Map<Record<string, any>, number>();
  for (const alias of node.aliases) {
    for (const path of alias.flattenPaths) {
      for (const { entity: p, ancestors, gatewayPath } of collectEntitiesWithAncestorsAtPath(
        ctx.data,
        path,
      )) {
        if (p == null || typeof p !== 'object') {
          continue;
        }
        // entityTypeName is the declaring parent type for resolveToBatch.
        const aliasParentType = ctx.schema.getType(alias.entityTypeName);
        if (
          (aliasParentType &&
            (isObjectType(aliasParentType) || isInterfaceType(aliasParentType)) &&
            !parentMatchesIslandType(p, aliasParentType, ctx.schema)) ||
          !parentAndAncestorsMatchTypeGuards(
            p,
            ancestors,
            node.parentTypeGuard,
            node.ancestorTypeGuards,
            ctx.schema,
          )
        ) {
          continue;
        }
        const existingIdx = byParent.get(p);
        if (existingIdx != null) {
          parentsWithPaths[existingIdx]!.gatewayPaths.push(gatewayPath);
          continue;
        }
        byParent.set(p, parentsWithPaths.length);
        parentsWithPaths.push({ parent: p, gatewayPaths: [gatewayPath] });
      }
    }
  }
  if (!parentsWithPaths.length) {
    return;
  }

  const assignResolveToField = (parent: Record<string, any>, fieldValue: any) => {
    const apply = (obj: Record<string, any>) => {
      // Same dual-write merge as resolveToWrite: overlapping interface hops can
      // both write author { id } / author { name }; replace still wins for null.
      if (
        fieldValue != null &&
        isPlanResolvedField(obj, responseKey) &&
        Object.prototype.hasOwnProperty.call(obj, responseKey) &&
        obj[responseKey] != null
      ) {
        defineDataProperty(obj, responseKey, mergeRootValues(obj[responseKey], fieldValue));
      } else {
        defineDataProperty(obj, responseKey, fieldValue);
      }
      markPlanResolvedField(obj, responseKey);
    };
    apply(parent);
    const forksMap = ctx.entityForks;
    if (!forksMap) {
      return;
    }
    const seenForks = new Set<Record<string, any>>([parent]);
    const queue = [...(forksMap.get(parent) ?? [])];
    while (queue.length) {
      const fork = queue.shift()!;
      if (seenForks.has(fork)) {
        continue;
      }
      seenForks.add(fork);
      apply(fork);
      const next = forksMap.get(fork);
      if (next?.length) {
        queue.push(...next);
      }
    }
  };

  const clientFieldNode = batch.clientFieldNode;
  const templates = additionalArgTemplates ?? {};
  const templateEntries = Object.entries(templates);
  const needsFieldArgs =
    templatesNeedFieldArgs(templates) ||
    resolveToJsonSelectionsNeedFieldArgs(
      sourceArgsJsonSelection,
      additionalArgsJsonSelection,
      resultSelection,
    );
  let fieldArgs: Record<string, any> = {};
  let gatewayFieldType: GraphQLOutputType | undefined;
  if (declaringType && (isObjectType(declaringType) || isInterfaceType(declaringType))) {
    const gf = declaringType.getFields()[clientFieldNode?.name.value ?? responseKey];
    gatewayFieldType = gf?.type;
  }
  if (clientFieldNode && needsFieldArgs) {
    let gatewayField: { type: any; args?: any } | undefined;
    if (declaringType && (isObjectType(declaringType) || isInterfaceType(declaringType))) {
      gatewayField = declaringType.getFields()[clientFieldNode.name.value];
    }
    if (gatewayField) {
      ensureUsedVariableValues(
        batch.usedVariableNames ??
          (clientFieldNode ? [...collectUsedVariableNames(clientFieldNode)] : []),
        ctx.variableValues,
        ctx.variableDefaults,
      );
      fieldArgs = getArgumentValues(
        gatewayField as any,
        clientFieldNode,
        asGetArgumentValuesVariables(ctx.variableValues),
      );
    }
  }

  type BatchArgGroup = {
    extraArgs: Record<string, any>;
    keys: any[];
    identityToIndex: Map<string, number>;
    /** Parent indices into parentsWithPaths that share these extra args. */
    parentIndices: number[];
    /** Parallel to parentIndices: packed-key index, or -1 for null keys. */
    parentKeyIndex: number[];
  };
  const groups: BatchArgGroup[] = [];
  const groupByExtraArgs = new Map<string, BatchArgGroup>();

  for (let i = 0; i < parentsWithPaths.length; i++) {
    const { parent, gatewayPaths } = parentsWithPaths[i]!;
    // Root parents are the empty ctx.data bag; read keys / `{root…}` from
    // rootValue only (never ctx.data — sibling mutation results live there).
    const isRootParent = parent === ctx.data && gatewayPaths.every(p => p.length === 0);
    const keySource: Record<string, any> = isRootParent
      ? ctx.rootValue != null && typeof ctx.rootValue === 'object'
        ? (ctx.rootValue as Record<string, any>)
        : Object.create(null)
      : parent;
    const extraArgs: Record<string, any> = {};
    const selectionResolverData = () => {
      const gatewayParentType =
        declaringType && (isObjectType(declaringType) || isInterfaceType(declaringType))
          ? declaringType
          : getDefinedRootType(ctx.schema, ctx.operation.operation);
      const primaryPath = gatewayPaths[0] ?? [];
      const infoPath = responsePathFromSegments(
        [...primaryPath, responseKey],
        gatewayParentType.name,
      );
      const clientFieldName = clientFieldNode?.name.value ?? responseKey;
      return {
        root: keySource,
        args: fieldArgs,
        context: ctx.contextValue,
        info: {
          schema: ctx.schema,
          parentType: gatewayParentType,
          fieldName: clientFieldName,
          fieldNodes: clientFieldNode ? [clientFieldNode] : [sourceField],
          fragments: ctx.fragments,
          operation: ctx.operation,
          variableValues: ctx.variableValues,
          path: infoPath ?? {
            typename: gatewayParentType.name,
            key: responseKey,
            prev: undefined,
          },
          rootValue: ctx.rootValue,
          returnType: gatewayFieldType,
        },
        env: typeof process !== 'undefined' ? process.env : {},
      };
    };
    if (additionalArgsJsonSelection?.trim()) {
      const mapped = applyResolveToJsonSelection(
        additionalArgsJsonSelection,
        selectionResolverData(),
      );
      if (mapped != null && typeof mapped === 'object' && !Array.isArray(mapped)) {
        // Clone so later object-template writes cannot mutate parent objects.
        Object.assign(extraArgs, clonePlainBatchArgs(mapped));
      }
    }
    // Non-`$batch` JSON sourceArgs (e.g. `locale: $this.locale` with classic
    // keysArg) must group parents by the evaluated args, same as object templates.
    if (
      sourceArgsJsonSelection?.trim() &&
      !resolveToJsonSourceArgsUsesBatch(sourceArgsJsonSelection)
    ) {
      const mapped = applyResolveToJsonSelection(sourceArgsJsonSelection, selectionResolverData());
      if (mapped != null && typeof mapped === 'object' && !Array.isArray(mapped)) {
        // Clone before object additionalArgs templates write nested paths.
        Object.assign(extraArgs, clonePlainBatchArgs(mapped));
      }
    }
    if (templateEntries.length) {
      const gatewayParentType =
        declaringType && (isObjectType(declaringType) || isInterfaceType(declaringType))
          ? declaringType
          : getDefinedRootType(ctx.schema, ctx.operation.operation);
      const primaryPath = gatewayPaths[0] ?? [];
      const infoPath = responsePathFromSegments(
        [...primaryPath, responseKey],
        gatewayParentType.name,
      );
      const clientFieldName = clientFieldNode?.name.value ?? responseKey;
      // Same resolverData shape as resolveToWrite (no infoStub).
      const info = {
        schema: ctx.schema,
        parentType: gatewayParentType,
        fieldName: clientFieldName,
        fieldNodes: clientFieldNode ? [clientFieldNode] : [sourceField],
        fragments: ctx.fragments,
        operation: ctx.operation,
        variableValues: ctx.variableValues,
        path: infoPath ?? {
          typename: gatewayParentType.name,
          key: responseKey,
          prev: undefined,
        },
        rootValue: ctx.rootValue,
      };
      const resolverData = {
        root: keySource,
        args: fieldArgs,
        context: ctx.contextValue,
        info: {
          ...info,
          returnType: gatewayFieldType,
        },
        env: typeof process !== 'undefined' ? process.env : {},
      };
      for (const [argPath, template] of templateEntries) {
        deepSetPath(extraArgs, argPath, evaluateResolveToArgValue(template, resolverData));
      }
    }
    const groupIdentity = stableBatchArgsIdentity(extraArgs);
    let group = groupByExtraArgs.get(groupIdentity);
    if (!group) {
      group = {
        extraArgs,
        keys: [],
        identityToIndex: new Map(),
        parentIndices: [],
        parentKeyIndex: [],
      };
      groupByExtraArgs.set(groupIdentity, group);
      groups.push(group);
    }
    group.parentIndices.push(i);
    const key = keyField ? deepGetPath(keySource, keyField) : undefined;
    if (key == null) {
      group.parentKeyIndex.push(-1);
      // Classic batchDelegate: null/undefined join key resolves to null (not []).
      assignResolveToField(parent, null);
      if (parent === ctx.data) {
        maybeAbortMutationAfterNullifiedRoot(
          ctx,
          responseKey,
          batch.clientFieldNode?.name.value ?? responseKey,
        );
      }
      continue;
    }
    // JSON `$batch` selections that read multiple parent fields must dedupe on
    // the full mapped identity, not only the inferred join key.
    const identity = stableBatchArgsIdentity(
      sourceArgsJsonSelection?.trim()
        ? jsonBatchParentIdentity(keySource, keyField, sourceArgsJsonSelection)
        : key,
    );
    let idx = group.identityToIndex.get(identity);
    if (idx == null) {
      idx = group.keys.length;
      group.identityToIndex.set(identity, idx);
      group.keys.push(key);
    }
    group.parentKeyIndex.push(idx);
  }

  const activeGroups = groups.filter(g => g.keys.length > 0);
  if (!activeGroups.length) {
    return;
  }

  const runGroup = (group: BatchArgGroup): MaybePromise<void> => {
    const { keys, parentIndices, parentKeyIndex, extraArgs } = group;
    // Clone so nested keysArg writes cannot mutate the group's shared extraArgs.
    // Avoid JSON round-trip so BigInt / Date / custom scalar values survive.
    const args: Record<string, any> = Object.keys(extraArgs).length
      ? (clonePlainBatchArgs(extraArgs) as Record<string, any>)
      : {};
    // `$batch` selections are evaluated once per group with the packed parents.
    // Non-`$batch` JSON sourceArgs were already folded into extraArgs at group time.
    if (
      sourceArgsJsonSelection?.trim() &&
      resolveToJsonSourceArgsUsesBatch(sourceArgsJsonSelection)
    ) {
      const batchParents: Record<string, any>[] = [];
      const seenBatch = new Set<string>();
      for (let gi = 0; gi < parentIndices.length; gi++) {
        if (parentKeyIndex[gi]! < 0) {
          continue;
        }
        const parentIdx = parentIndices[gi]!;
        const { parent, gatewayPaths } = parentsWithPaths[parentIdx]!;
        const isRootParent = parent === ctx.data && gatewayPaths.every(p => p.length === 0);
        const keySource: Record<string, any> = isRootParent
          ? ctx.rootValue != null && typeof ctx.rootValue === 'object'
            ? (ctx.rootValue as Record<string, any>)
            : Object.create(null)
          : parent;
        const dedupeKey = stableBatchArgsIdentity(
          jsonBatchParentIdentity(keySource, keyField, sourceArgsJsonSelection),
        );
        if (seenBatch.has(dedupeKey)) {
          continue;
        }
        seenBatch.add(dedupeKey);
        batchParents.push(keySource);
      }
      const firstParentIdx =
        parentIndices.find((_, gi) => parentKeyIndex[gi]! >= 0) ?? parentIndices[0]!;
      const { parent: firstParent, gatewayPaths: firstPaths } = parentsWithPaths[firstParentIdx]!;
      const isRootParent = firstParent === ctx.data && firstPaths.every(p => p.length === 0);
      const firstKeySource: Record<string, any> = isRootParent
        ? ctx.rootValue != null && typeof ctx.rootValue === 'object'
          ? (ctx.rootValue as Record<string, any>)
          : Object.create(null)
        : firstParent;
      const mapped = applyResolveToJsonSelection(
        sourceArgsJsonSelection,
        {
          root: firstKeySource,
          args: fieldArgs,
          context: ctx.contextValue,
          env: typeof process !== 'undefined' ? process.env : {},
        },
        Object.create(null),
        batchParents,
      );
      if (mapped != null && typeof mapped === 'object' && !Array.isArray(mapped)) {
        // Clone so nested keysArg writes (e.g. input.ids) cannot mutate parent
        // objects returned by reference from JSONSelection (`input: $this.filter`).
        Object.assign(args, clonePlainBatchArgs(mapped));
      }
    }
    // Classic keysArg packing is independent of JSON arg mapping (e.g. locale
    // from `$context` plus `ids` from keyField). `$batch` hops omit keysArg.
    if (keysArg) {
      deepSetPath(args, keysArg, keys);
    }

    const firstParentIdx = parentIndices[0]!;
    const firstPrimaryPath = parentsWithPaths[firstParentIdx]!.gatewayPaths[0] ?? [];
    const infoPath = responsePathFromSegments([...firstPrimaryPath, responseKey]);
    const info = {
      schema: ctx.schema,
      parentType: getDefinedRootType(ctx.schema, ctx.operation.operation),
      fieldName: sourceField.name.value,
      fieldNodes: [sourceField],
      fragments: ctx.fragments,
      operation: ctx.operation,
      variableValues: ctx.variableValues,
      path: infoPath ?? { typename: undefined, key: responseKey, prev: undefined },
      rootValue: ctx.rootValue,
    };

    const clientFieldName = batch.clientFieldNode?.name.value ?? responseKey;
    const maybeAbortIfRootNull = (parent: Record<string, any>, written: any) => {
      if (parent === ctx.data && written == null) {
        maybeAbortMutationAfterNullifiedRoot(ctx, responseKey, clientFieldName);
      }
    };

    const writeErrorToGroupParents = (value: unknown) => {
      for (let m = 0; m < parentIndices.length; m++) {
        if (parentKeyIndex[m]! < 0) {
          continue;
        }
        const { parent, gatewayPaths } = parentsWithPaths[parentIndices[m]!]!;
        const gqlErr = errorFromFetchThrow(value, node.subschema, responseKey, sourceField);
        for (const gatewayPath of gatewayPaths) {
          ctx.errors.push(
            new GraphQLError(gqlErr.message, {
              originalError: gqlErr.originalError ?? (value instanceof Error ? value : undefined),
              nodes: gqlErr.nodes,
              source: gqlErr.source,
              positions: gqlErr.positions,
              path: [...gatewayPath, responseKey],
              extensions: gqlErr.extensions,
            }),
          );
        }
        assignResolveToField(parent, null);
        maybeAbortIfRootNull(parent, null);
      }
    };

    const gatewayFieldType =
      declaringType && (isObjectType(declaringType) || isInterfaceType(declaringType))
        ? declaringType.getFields()[clientFieldName]?.type
        : undefined;

    const mapResultsToParents = (raw: any) => {
      // Delegation already handles generated overlap aliases; a second unwrap
      // can rename client `_nullable_*` response keys (parity with resolveToWrite).
      const selectionResolverData = {
        root: Object.create(null),
        args: fieldArgs,
        context: ctx.contextValue,
        info: { returnType: gatewayFieldType },
        env: typeof process !== 'undefined' ? process.env : {},
      };
      const jsonResultSelection =
        resultSelection && !isResolveToDottedResultSelection(resultSelection)
          ? resultSelection
          : undefined;
      let payload: any = raw;
      // JSON resultSelection can drop valueKeyField (e.g. `name: displayName`).
      // Read keys from source rows first, then map values for write-back.
      let keyedMapped: Array<{ key: any; value: any }> | undefined;
      if (jsonResultSelection && valueKeyField) {
        const peeled = peelJsonResultSelectionListEnvelope(raw, jsonResultSelection);
        const rawItems = peeled ? peeled.rows : Array.isArray(raw) ? raw : raw == null ? [] : [raw];
        const rowSelection = peeled?.body ?? jsonResultSelection;
        keyedMapped = rawItems.map(item => {
          if (item instanceof Error || item == null) {
            return { key: null, value: item };
          }
          return {
            key: deepGetPath(item, valueKeyField),
            value: extractResolveToResultFromSelection(item, rowSelection, selectionResolverData),
          };
        });
        payload = keyedMapped.map(entry => entry.value);
      } else if (resultSelection && isResolveToDottedResultSelection(resultSelection)) {
        // Numeric/dotted paths apply per batch row (classic `result: "0"` parity).
        if (Array.isArray(raw)) {
          payload = raw.map(item =>
            extractResolveToResultFromSelection(item, resultSelection, selectionResolverData),
          );
        } else {
          payload = extractResolveToResultFromSelection(
            raw,
            resultSelection,
            selectionResolverData,
          );
        }
      } else if (resultSelection) {
        payload = extractResolveToResultFromSelection(raw, resultSelection, selectionResolverData);
      } else if (resultPath) {
        // Same extraction as per-parent resolveToWrite, then list-wrap for key map.
        if (Array.isArray(payload)) {
          payload = payload.map(item => extractResolveToResult(item, resultPath));
        } else {
          payload = extractResolveToResult(payload, resultPath);
        }
      }
      // Successful payload items must use real Error instances - duck-typing
      // `{ message, extensions }` would null valid JSON scalar rows.
      if (payload instanceof Error) {
        writeErrorToGroupParents(payload);
        return;
      }
      if (Array.isArray(payload) && payload.some(item => item instanceof Error)) {
        // A resultPath extraction error on the sole payload should null every parent.
        const errItem = payload.find(item => item instanceof Error);
        if (errItem && payload.length === 1) {
          writeErrorToGroupParents(errItem);
          return;
        }
      }
      const items = Array.isArray(payload) ? payload : payload == null ? [] : [payload];
      let perKey: any[];
      // Multi-field `$batch` identity is composite: matching solely by
      // valueKeyField would re-collapse parents that share a join key but
      // differ in another mapped field. Unique join keys still use keyed
      // matching (survives response reordering); duplicate keys consume
      // successive same-key rows in response order.
      const multiFieldBatchIdentity =
        batchFieldPathsFromJsonSelection(sourceArgsJsonSelection).length > 1;
      const keyCounts = new Map<any, number>();
      for (const key of keys) {
        keyCounts.set(key, (keyCounts.get(key) ?? 0) + 1);
      }
      const hasDuplicateJoinKeys = [...keyCounts.values()].some(count => count > 1);
      // Raw null rows have no valueKeyField; dropping them would shift duplicate
      // key consumption. Keep index alignment for that ambiguous case.
      const rawNullShiftsDuplicateKeys =
        multiFieldBatchIdentity &&
        hasDuplicateJoinKeys &&
        !keyedMapped &&
        items.some(item => item == null && !(item instanceof Error));
      if (valueKeyField && !rawNullShiftsDuplicateKeys) {
        const matchesByKey = new Map<any, any[]>();
        if (keyedMapped) {
          for (const entry of keyedMapped) {
            if (entry.value instanceof Error) {
              const gqlErr = errorFromFetchThrow(
                entry.value,
                node.subschema,
                responseKey,
                sourceField,
              );
              ctx.errors.push(
                new GraphQLError(gqlErr.message, {
                  originalError:
                    gqlErr.originalError ??
                    (entry.value instanceof Error ? entry.value : undefined),
                  nodes: gqlErr.nodes,
                  source: gqlErr.source,
                  positions: gqlErr.positions,
                  path: gqlErr.path,
                  extensions: gqlErr.extensions,
                }),
              );
              continue;
            }
            if (entry.key == null) {
              continue;
            }
            // Keep null mapped values so duplicate-key slots stay aligned.
            const bucket = matchesByKey.get(entry.key);
            if (bucket) {
              bucket.push(entry.value);
            } else {
              matchesByKey.set(entry.key, [entry.value]);
            }
          }
        } else {
          for (const item of items) {
            if (item instanceof Error) {
              // No valueKeyField to attribute to one parent; record once unpathed.
              const gqlErr = errorFromFetchThrow(item, node.subschema, responseKey, sourceField);
              ctx.errors.push(
                new GraphQLError(gqlErr.message, {
                  originalError: gqlErr.originalError ?? (item instanceof Error ? item : undefined),
                  nodes: gqlErr.nodes,
                  source: gqlErr.source,
                  positions: gqlErr.positions,
                  path: gqlErr.path,
                  extensions: gqlErr.extensions,
                }),
              );
              continue;
            }
            if (item == null) {
              continue;
            }
            const resultKey = deepGetPath(item, valueKeyField);
            if (resultKey == null) {
              continue;
            }
            const bucket = matchesByKey.get(resultKey);
            if (bucket) {
              bucket.push(item);
            } else {
              matchesByKey.set(resultKey, [item]);
            }
          }
        }
        const incompleteDuplicateKeys = new Set<any>();
        if (multiFieldBatchIdentity && hasDuplicateJoinKeys) {
          for (const [key, count] of keyCounts) {
            if (count > 1 && (matchesByKey.get(key)?.length ?? 0) < count) {
              incompleteDuplicateKeys.add(key);
            }
          }
        }
        const dupKeyMismatch =
          incompleteDuplicateKeys.size > 0
            ? new GraphQLError(
                `Batch @resolveTo field "${responseKey}" returned too few items for duplicate join keys`,
                { path: [responseKey] },
              )
            : null;
        const consumedByKey = new Map<any, number>();
        perKey = keys.map(key => {
          if (dupKeyMismatch && incompleteDuplicateKeys.has(key)) {
            return dupKeyMismatch;
          }
          const matches = matchesByKey.get(key);
          const duplicateComposite =
            multiFieldBatchIdentity && (keyCounts.get(key) ?? 0) > 1;
          if (listReturnType) {
            if (!duplicateComposite) {
              // Classic keyed lists: every match for this join key.
              return matches ?? [];
            }
            // One same-key row per composite parent (response order).
            const idx = consumedByKey.get(key) ?? 0;
            consumedByKey.set(key, idx + 1);
            const one = matches?.[idx];
            if (one == null) {
              return [];
            }
            return Array.isArray(one) ? one : [one];
          }
          if (!duplicateComposite) {
            return matches?.[0] ?? null;
          }
          // Duplicate join keys: assign the next unmatched same-key row.
          // Remote must preserve relative order among those duplicates.
          const idx = consumedByKey.get(key) ?? 0;
          consumedByKey.set(key, idx + 1);
          return matches?.[idx] ?? null;
        });
      } else if (Array.isArray(payload) && payload.length !== keys.length) {
        // Deduped keys expect one positional entry each; a shorter/longer remote
        // list would silently shift later parents onto the wrong values.
        const mismatch = new GraphQLError(
          `Batch @resolveTo field "${responseKey}" returned ${payload.length} items for ${keys.length} keys`,
          { path: [responseKey] },
        );
        perKey = keys.map(() => mismatch);
      } else {
        // Index-aligned batch (DataLoader / argsFromKeys parity).
        perKey = keys.map((_, i) => items[i] ?? null);
      }
      for (let m = 0; m < parentIndices.length; m++) {
        const ki = parentKeyIndex[m]!;
        if (ki < 0) {
          continue;
        }
        const value = perKey[ki];
        const { parent, gatewayPaths } = parentsWithPaths[parentIndices[m]!]!;
        if (value instanceof Error) {
          const gqlErr = errorFromFetchThrow(value, node.subschema, responseKey, sourceField);
          for (const gatewayPath of gatewayPaths) {
            ctx.errors.push(
              new GraphQLError(gqlErr.message, {
                originalError: gqlErr.originalError ?? value,
                nodes: gqlErr.nodes,
                source: gqlErr.source,
                positions: gqlErr.positions,
                path: [...gatewayPath, responseKey],
                extensions: gqlErr.extensions,
              }),
            );
          }
          // Errors write null (not []) so non-null list fields still propagate.
          assignResolveToField(parent, null);
          maybeAbortIfRootNull(parent, null);
          continue;
        }
        // Harvest once for the shared parent against a responseKey-relative
        // base, then fan each nested suffix to every gatewayPaths entry
        // (`[shared, shared]` must error at books.0 and books.1).
        const embeddedErrors: Error[] = [];
        const resultSegs = resultPath ? parseResolveToResultSegments(resultPath) : undefined;
        const harvestBasePath: Array<string | number> = [responseKey];
        const harvested = harvestBatchResolveToErrors(
          value,
          harvestBasePath,
          embeddedErrors,
          new WeakSet(),
          resultSegs,
        );
        for (const err of embeddedErrors) {
          const gqlErr =
            err instanceof GraphQLError
              ? err
              : new GraphQLError(err instanceof Error ? err.message : String(err), {
                  originalError: err instanceof Error ? err : undefined,
                  path: harvestBasePath,
                });
          // Harvest already stripped resultPath when relocating — derive the
          // fan-out suffix from that path only (a second strip would drop a
          // nested field that reuses a resultPath segment, e.g. profile.profile).
          const suffix = errorPathSuffixUnder(gqlErr.path, harvestBasePath);
          for (const gatewayPath of gatewayPaths) {
            ctx.errors.push(
              new GraphQLError(gqlErr.message, {
                originalError: gqlErr.originalError ?? (err instanceof Error ? err : undefined),
                nodes: gqlErr.nodes,
                source: gqlErr.source,
                positions: gqlErr.positions,
                path: [...gatewayPath, responseKey, ...suffix],
                extensions: gqlErr.extensions,
              }),
            );
          }
        }
        let written = prepareResolveToWriteValue(harvested, gatewayFieldType, node.subschema);
        // resultPath extraction yields wire leaves (delegation parsed the
        // wrapper only) — coerce before LOCAL_ROOT_LEAF / projection.
        if (
          (resultPath || (resultSelection && isResolveToDottedResultSelection(resultSelection))) &&
          written != null &&
          gatewayFieldType != null &&
          isLeafOutputType(gatewayFieldType)
        ) {
          written = coerceProjectedResolveToLeaf(written, gatewayFieldType);
        }
        assignResolveToField(parent, written);
        maybeAbortIfRootNull(parent, written);
      }
    };

    const hopOperation = sourceOperation ?? OperationTypeNode.QUERY;
    const hopReturnType = resolveToHopReturnType(
      node.subschema,
      hopOperation,
      sourceField.name.value,
    );
    return handleMaybePromise(
      () =>
        delegateToSchema({
          schema: node.subschema,
          operation: hopOperation,
          fieldName: sourceField.name.value,
          args,
          selectionSet: sourceField.selectionSet,
          context: ctx.contextValue,
          info: info as any,
          returnType: hopReturnType,
          skipTypeMerging: true,
        }),
      value => {
        if (value instanceof Error || isGraphQLErrorLike(value)) {
          writeErrorToGroupParents(value);
          return;
        }
        mapResultsToParents(value);
      },
      err => {
        writeErrorToGroupParents(err);
      },
    );
  };

  if (activeGroups.length === 1) {
    return runGroup(activeGroups[0]!);
  }
  const settled = activeGroups.map(runGroup);
  if (settled.some(isPromise)) {
    return Promise.all(settled.map(r => (isPromise(r) ? r : Promise.resolve(r)))).then(
      () => undefined,
    );
  }
}
