/**
 * Production Router-shaped execute body (Hive router-runtime executor.ts algorithms).
 *
 * Kahn schedule from Mesh dependsOn for syncTopo plans. Eligible Fetch/BatchFetch
 * hops run the thin flatten/deepMerge/reuseFrom path; Island / resolveTo /
 * fromContext / runIf / interface-union / non-batched merge fall through to
 * classic node runners on the same schedule (controlled per-node fallback).
 *
 * All-thin plans (`ctx.leanWire`): Exp-style plain bag — one root
 * OBJECT_SUBSCHEMA stamp so wire projection threads fromSubgraph without
 * per-object writes/deletes.
 *
 * Ported algorithms:
 * - Kahn schedule from Mesh dependsOn (waits / dependents)
 * - mutable-path flatten walk (Field segments + list auto-expand)
 * - in-place deepMerge into the data bag
 * - plan-stamped reuseFrom → copy leaves from earlier producers
 */
import {
  GraphQLError,
  getNamedType,
  isAbstractType,
  isObjectType,
  isUnionType,
  OperationTypeNode,
  type SelectionSetNode,
} from 'graphql';
import { OBJECT_SUBSCHEMA_SYMBOL, type Subschema } from '@graphql-tools/delegate';
import { getDefinedRootType, type ExecutionResult } from '@graphql-tools/utils';
import { handleMaybePromise, isPromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import {
  getBatchedMergeEntry as getBatchedMergeEntryImport,
  mergeArgsFromKeys as mergeArgsFromKeysImport,
} from '../mergeEntry.js';
import { getRepresentationIdentity as getRepresentationIdentityImport } from '../representationIdentity.js';
import { parentWithStitchKeysAsFields as parentWithStitchKeysAsFieldsImport } from '../stitchKeyAlias.js';
import type {
  BackboneExecutionContext,
  PathSegment,
  QueryPlanNode,
  QueryPlanNodes,
} from '../types.js';
import {
  bindMergeNodeVariables as bindMergeNodeVariablesImport,
  executeBatchFetchNode as executeBatchFetchNodeImport,
  matchEntityParent as matchEntityParentImport,
} from './batchFetchNode.js';
import { runOneNode as runOneNodeImport } from './dataflow.js';
import {
  registerReuseProducer as registerReuseProducerImport,
  tryReuseEntityIntoParent as tryReuseEntityIntoParentImport,
} from './entityReuse.js';
import { locateRootFieldErrors as locateRootFieldErrorsImport } from './errors.js';
import { getSubschemaExecutor as getSubschemaExecutorImport } from './executors.js';
import { executeFetchNode as executeFetchNodeImport } from './fetchNode.js';
import { executeIslandNode as executeIslandNodeImport } from './islandNode.js';
import { leanStampRootValue as leanStampRootValueImport } from './leanWire.js';
import {
  ensureUsedVariableValues as ensureUsedVariableValuesImport,
  pickClientVariables as pickClientVariablesImport,
} from './variables.js';

// Capture live ESM bindings once (vitest export-getter tax on sticky hot path).
const getBatchedMergeEntry = getBatchedMergeEntryImport;
const mergeArgsFromKeys = mergeArgsFromKeysImport;
const getRepresentationIdentity = getRepresentationIdentityImport;
const parentWithStitchKeysAsFields = parentWithStitchKeysAsFieldsImport;
const bindMergeNodeVariables = bindMergeNodeVariablesImport;
const executeBatchFetchNode = executeBatchFetchNodeImport;
const matchEntityParent = matchEntityParentImport;
const runOneNode = runOneNodeImport;
const registerReuseProducer = registerReuseProducerImport;
const tryReuseEntityIntoParent = tryReuseEntityIntoParentImport;
const locateRootFieldErrors = locateRootFieldErrorsImport;
const getSubschemaExecutor = getSubschemaExecutorImport;
const executeFetchNode = executeFetchNodeImport;
const executeIslandNode = executeIslandNodeImport;
const leanStampRootValue = leanStampRootValueImport;
const ensureUsedVariableValues = ensureUsedVariableValuesImport;
const pickClientVariables = pickClientVariablesImport;

/** Stamp subschema on the merged object (wire projection fromSubgraph). */
function stampEntity(parent: Record<string, any>, subschema: Subschema): void {
  (parent as any)[OBJECT_SUBSCHEMA_SYMBOL] = subschema;
}

function entityTypeIsConcreteObject(ctx: BackboneExecutionContext, typeName: string): boolean {
  const t = ctx.schema.getType(typeName);
  // Object only — interface/union entity hops stay on classic Cast path.
  return isObjectType(t) && !isUnionType(t);
}

function rootFieldReturnsAbstract(
  ctx: BackboneExecutionContext,
  node: Extract<QueryPlanNode, { kind: 'Fetch' }>,
): boolean {
  if (node.rootField == null) return false;
  try {
    const rootType = getDefinedRootType(ctx.schema, ctx.operation.operation);
    const field = rootType.getFields()[node.rootField.name.value];
    if (field == null) return false;
    return isAbstractType(getNamedType(field.type));
  } catch {
    return true;
  }
}

/** Router deepMerge (executor.ts) — mutates target in place. */
export function routerDeepMerge(target: any, source: any): any {
  if (source == null || target === source) {
    return target ?? source;
  }
  if (
    target == null ||
    typeof target !== 'object' ||
    typeof source !== 'object' ||
    Array.isArray(target) !== Array.isArray(source)
  ) {
    return source;
  }
  if (Array.isArray(target)) {
    const length = Math.min(target.length, source.length);
    for (let i = 0; i < length; i++) {
      target[i] = routerDeepMerge(target[i], source[i]);
    }
    return target;
  }
  for (const key in source) {
    if (key === '__proto__') continue;
    target[key] = Object.hasOwn(target, key)
      ? routerDeepMerge(target[key], source[key])
      : source[key];
  }
  return target;
}

/** Router traverseFlattenPath Field/List subset. */
export function traverseFlattenPath(
  current: unknown,
  path: PathSegment[],
  index: number,
  out: Array<Record<string, any>>,
): void {
  if (current == null) return;
  if (index === path.length) {
    if (typeof current === 'object' && !Array.isArray(current)) {
      out.push(current as Record<string, any>);
    } else if (Array.isArray(current)) {
      for (const item of current) {
        if (item != null && typeof item === 'object' && !Array.isArray(item)) {
          out.push(item as Record<string, any>);
        }
      }
    }
    return;
  }
  const segment = path[index]!;
  if (typeof segment === 'number') {
    if (Array.isArray(current)) {
      traverseFlattenPath(current[segment], path, index + 1, out);
    }
    return;
  }
  if (Array.isArray(current)) {
    for (const item of current) {
      traverseFlattenPath(item, path, index, out);
    }
    return;
  }
  if (typeof current === 'object') {
    const next = (current as Record<string, any>)[segment];
    if (Array.isArray(next)) {
      for (const item of next) {
        traverseFlattenPath(item, path, index + 1, out);
      }
    } else {
      traverseFlattenPath(next, path, index + 1, out);
    }
  }
}

function collectAtPaths(
  data: Record<string, any>,
  paths: PathSegment[][],
  typeName: string,
  ctx: BackboneExecutionContext,
): Array<Record<string, any>> {
  const located: Array<Record<string, any>> = [];
  const seen = new Set<Record<string, any>>();
  for (const path of paths) {
    const chunk: Array<Record<string, any>> = [];
    traverseFlattenPath(data, path, 0, chunk);
    for (const p of chunk) {
      if (matchEntityParent(p, typeName, ctx.schema) && !seen.has(p)) {
        seen.add(p);
        located.push(p);
      }
    }
  }
  return located;
}

/**
 * Plan-level gate: Router-shaped Kahn schedule owns this selection.
 * Per-node thin vs classic is decided by {@link nodeUsesThinRunner}.
 * Abstract roots stay on classic syncTopo (type-error nullification fidelity).
 */
export function planEnablesRouterShaped(
  execution: QueryPlanNodes,
  ctx: BackboneExecutionContext,
): boolean {
  if (!ctx.wireFinalResult) {
    return false;
  }
  if (ctx.wireProjection?.inPlace !== true) {
    return false;
  }
  if (execution.mode !== 'syncTopo') {
    return false;
  }
  // Mutations need serial root-field abort semantics (classic syncTopo).
  if (ctx.operation.operation !== OperationTypeNode.QUERY) {
    return false;
  }
  if (!execution.nodes.length) {
    return false;
  }
  for (const node of execution.nodes) {
    if (node.kind === 'Fetch' && node.rootField != null && rootFieldReturnsAbstract(ctx, node)) {
      return false;
    }
  }
  return true;
}

/**
 * Thin Fetch/BatchFetch runner eligibility. Everything else uses classic
 * runners on the same Kahn schedule (Island, resolveTo, fromContext, …).
 */
export function nodeUsesThinRunner(node: QueryPlanNode, ctx: BackboneExecutionContext): boolean {
  if (node.kind === 'Fetch') {
    if (node.runIf != null) return false;
    if (node.resolveToWrite != null) return false;
    if (node.contextArguments != null || node.contextPathBinds != null) return false;
    if (node.contextAliasTemplate != null) return false;
    if (node.delegatedDocument != null) return false;
    if (node.continue != null) return false;
    if (node.parentTypeGuard != null || node.ancestorTypeGuards != null) return false;
    if (node.entityTypeName != null) {
      if (!entityTypeIsConcreteObject(ctx, node.entityTypeName)) {
        return false;
      }
      if (getBatchedMergeEntry(node.subschema, node.entityTypeName) == null) {
        return false;
      }
    }
    if (node.rootField != null && rootFieldReturnsAbstract(ctx, node)) {
      return false;
    }
    return true;
  }
  if (node.kind === 'BatchFetch') {
    if (node.runIf != null) return false;
    if (node.resolveToBatch != null) return false;
    if ((node as { continue?: unknown }).continue != null) return false;
    if (node.contextArguments != null) return false;
    if (node.parentTypeGuard != null || node.ancestorTypeGuards != null) return false;
    if (!node.aliases.length) return false;
    for (const a of node.aliases) {
      if (a.runIf != null) return false;
      if (a.contextArguments != null) return false;
      if (!entityTypeIsConcreteObject(ctx, a.entityTypeName)) {
        return false;
      }
      if (getBatchedMergeEntry(node.subschema, a.entityTypeName) == null) {
        return false;
      }
    }
    return true;
  }
  return false;
}

function pushResultErrors(
  ctx: BackboneExecutionContext,
  errors: readonly GraphQLError[] | undefined,
  rootField?: Extract<QueryPlanNode, { kind: 'Fetch' }>['rootField'],
): void {
  if (!errors?.length) return;
  if (rootField != null) {
    const key = rootField.alias?.value ?? rootField.name.value;
    ctx.errors.push(...locateRootFieldErrors(errors, key, rootField));
    return;
  }
  for (const error of errors) {
    ctx.errors.push(
      error instanceof GraphQLError
        ? error
        : new GraphQLError(
            typeof (error as any)?.message === 'string' ? (error as any).message : String(error),
          ),
    );
  }
}

function hopVariables(
  ctx: BackboneExecutionContext,
  variableNames: readonly string[] | undefined,
): Record<string, any> {
  const names = variableNames ?? [];
  if (!names.length) {
    return Object.create(null);
  }
  ensureUsedVariableValues(names, ctx.variableValues, ctx.variableCoercers);
  return pickClientVariables(names, ctx) ?? Object.create(null);
}

function runRootFetch(
  ctx: BackboneExecutionContext,
  node: Extract<QueryPlanNode, { kind: 'Fetch' }>,
): MaybePromise<void> {
  if (!node.document || !node.rootField) return;
  const executor = getSubschemaExecutor(node.subschema, ctx.contextValue);
  const variables = hopVariables(ctx, node.variableNames);
  return handleMaybePromise(
    () =>
      executor({
        document: node.document!,
        variables,
        context: ctx.contextValue,
        rootValue: node.subschema.rootValue ?? ctx.rootValue,
        operationType: OperationTypeNode.QUERY,
        signal: ctx.signal,
        subgraphName: node.subschema.name,
      }) as MaybePromise<ExecutionResult>,
    (result: ExecutionResult) => {
      if (result.errors?.length) {
        pushResultErrors(ctx, result.errors as GraphQLError[], node.rootField!);
      }
      if (result.data && typeof result.data === 'object') {
        // All-thin: plain merge — bag stamp set once in executeRouterShapedSelection.
        const payload =
          ctx.leanWire === true ? result.data : leanStampRootValue(result.data, node.subschema);
        routerDeepMerge(ctx.data, payload);
        if (node.id) {
          const roots: Array<Record<string, any>> = [];
          for (const key of Object.keys(result.data)) {
            const v = (result.data as any)[key];
            if (Array.isArray(v)) {
              for (const item of v) {
                if (item != null && typeof item === 'object') roots.push(item);
              }
            } else if (v != null && typeof v === 'object') {
              roots.push(v);
            }
          }
          registerReuseProducer(ctx, node.id, roots);
        }
      }
    },
  );
}

function runEntityFetch(
  ctx: BackboneExecutionContext,
  node: Extract<QueryPlanNode, { kind: 'Fetch' }>,
): MaybePromise<void> {
  if (!node.entityTypeName || !node.flattenPaths?.length) return;
  let parents = collectAtPaths(ctx.data, node.flattenPaths, node.entityTypeName, ctx);
  const emptySelection = node.selectionSet as SelectionSetNode;
  parents = parents.filter(
    p =>
      !tryReuseEntityIntoParent(
        ctx,
        node.subschema,
        node.entityTypeName!,
        p,
        emptySelection,
        undefined,
        node.reuseSelection,
        node.reuseFrom,
      ),
  );
  if (!parents.length) return;

  const entry = getBatchedMergeEntry(node.subschema, node.entityTypeName);
  // Controlled fallback: non-batched merge stays on classic Fetch.
  if (!entry || !node.document) {
    return executeFetchNode(node, ctx);
  }

  const keys: any[] = [];
  const identityToIndex = new Map<string, number>();
  const parentKeyIndex = new Array<number>(parents.length);
  for (let i = 0; i < parents.length; i++) {
    const key = entry.key(parentWithStitchKeysAsFields(parents[i]!));
    if (key == null) {
      parentKeyIndex[i] = -1;
      continue;
    }
    const identity = getRepresentationIdentity(
      typeof key === 'object' && key != null
        ? { __typename: node.entityTypeName, ...(key as object) }
        : { __typename: node.entityTypeName, id: key },
    );
    let idx = identityToIndex.get(identity);
    if (idx == null) {
      idx = keys.length;
      identityToIndex.set(identity, idx);
      keys.push(key);
    }
    parentKeyIndex[i] = idx;
  }
  if (!keys.length) return;

  const variables = bindMergeNodeVariables(
    mergeArgsFromKeys(entry, keys, node.subschema.schema),
    node.variableNames,
    ctx,
    node.mergeVariableName,
  );
  const executor = getSubschemaExecutor(node.subschema, ctx.contextValue);
  return handleMaybePromise(
    () =>
      executor({
        document: node.document!,
        variables,
        context: ctx.contextValue,
        rootValue: node.subschema.rootValue ?? ctx.rootValue,
        operationType: OperationTypeNode.QUERY,
        signal: ctx.signal,
        subgraphName: node.subschema.name,
      }) as MaybePromise<ExecutionResult>,
    (result: ExecutionResult) => {
      if (result.errors?.length) {
        pushResultErrors(ctx, result.errors as GraphQLError[]);
      }
      let entities = result.data?.[entry.fieldName];
      if (entry.valuesFromResults != null && entities != null) {
        entities = entry.valuesFromResults(entities, keys);
      }
      if (!Array.isArray(entities)) return;
      const produced: Array<Record<string, any>> = [];
      for (let i = 0; i < parents.length; i++) {
        const ki = parentKeyIndex[i]!;
        if (ki < 0) continue;
        const entity = entities[ki];
        if (entity == null || typeof entity !== 'object' || entity instanceof Error) continue;
        routerDeepMerge(parents[i], entity);
        if (ctx.leanWire !== true) {
          stampEntity(parents[i]!, node.subschema);
        }
        produced.push(parents[i]!);
      }
      registerReuseProducer(ctx, node.id, produced);
    },
  );
}

function runBatchFetch(
  ctx: BackboneExecutionContext,
  node: Extract<QueryPlanNode, { kind: 'BatchFetch' }>,
): MaybePromise<void> {
  if (!node.document || !node.aliases.length) return;
  const allKeys: any[] = [];
  const prepared: Array<{
    parents: Array<Record<string, any>>;
    parentKeyIndex: number[];
    keyOffset: number;
    entry: NonNullable<ReturnType<typeof getBatchedMergeEntry>>;
  }> = [];
  let mergeEntry: ReturnType<typeof getBatchedMergeEntry> = null;

  for (const a of node.aliases) {
    let parents = collectAtPaths(ctx.data, a.flattenPaths, a.entityTypeName, ctx);
    parents = parents.filter(
      p =>
        !tryReuseEntityIntoParent(
          ctx,
          node.subschema,
          a.entityTypeName,
          p,
          a.selectionSet,
          undefined,
          a.reuseSelection,
          node.reuseFrom,
        ),
    );
    const entry = getBatchedMergeEntry(node.subschema, a.entityTypeName);
    if (!entry || !parents.length) {
      prepared.push({
        parents: [],
        parentKeyIndex: [],
        keyOffset: allKeys.length,
        entry: entry as any,
      });
      continue;
    }
    if (mergeEntry == null) mergeEntry = entry;
    const keys: any[] = [];
    const identityToIndex = new Map<string, number>();
    const parentKeyIndex = new Array<number>(parents.length);
    for (let i = 0; i < parents.length; i++) {
      const key = entry.key(parentWithStitchKeysAsFields(parents[i]!));
      if (key == null) {
        parentKeyIndex[i] = -1;
        continue;
      }
      const identity =
        typeof key === 'string' || typeof key === 'number'
          ? `${a.entityTypeName}\0${key}`
          : getRepresentationIdentity({ __typename: a.entityTypeName, ...(key as object) });
      let idx = identityToIndex.get(String(identity));
      if (idx == null) {
        idx = keys.length;
        identityToIndex.set(String(identity), idx);
        keys.push(key);
      }
      parentKeyIndex[i] = idx;
    }
    const keyOffset = allKeys.length;
    for (const k of keys) allKeys.push(k);
    prepared.push({ parents, parentKeyIndex, keyOffset, entry });
  }

  if (!mergeEntry || !allKeys.length) {
    if (!mergeEntry) {
      return executeBatchFetchNode(node, ctx);
    }
    return;
  }

  const variables = bindMergeNodeVariables(
    mergeArgsFromKeys(mergeEntry, allKeys, node.subschema.schema),
    node.variableNames,
    ctx,
    node.mergeVariableName,
  );
  const executor = getSubschemaExecutor(node.subschema, ctx.contextValue);
  const fieldName = mergeEntry.fieldName;
  return handleMaybePromise(
    () =>
      executor({
        document: node.document!,
        variables,
        context: ctx.contextValue,
        rootValue: node.subschema.rootValue ?? ctx.rootValue,
        operationType: OperationTypeNode.QUERY,
        signal: ctx.signal,
        subgraphName: node.subschema.name,
      }) as MaybePromise<ExecutionResult>,
    (result: ExecutionResult) => {
      if (result.errors?.length) {
        pushResultErrors(ctx, result.errors as GraphQLError[]);
      }
      let entities = result.data?.[fieldName];
      if (mergeEntry!.valuesFromResults != null && entities != null) {
        entities = mergeEntry!.valuesFromResults(entities, allKeys);
      }
      if (!Array.isArray(entities)) return;
      const produced: Array<Record<string, any>> = [];
      for (const prep of prepared) {
        if (!prep.parents.length) continue;
        for (let i = 0; i < prep.parents.length; i++) {
          const ki = prep.parentKeyIndex[i]!;
          if (ki < 0) continue;
          const entity = entities[prep.keyOffset + ki];
          if (entity == null || typeof entity !== 'object' || entity instanceof Error) continue;
          routerDeepMerge(prep.parents[i], entity);
          if (ctx.leanWire !== true) {
            stampEntity(prep.parents[i]!, node.subschema);
          }
          produced.push(prep.parents[i]!);
        }
      }
      registerReuseProducer(ctx, node.id, produced);
    },
  );
}

function runNode(
  ctx: BackboneExecutionContext,
  node: QueryPlanNode,
  thinRunner: boolean,
): MaybePromise<void> {
  if (thinRunner) {
    if (node.kind === 'Fetch') {
      return node.rootField ? runRootFetch(ctx, node) : runEntityFetch(ctx, node);
    }
    if (node.kind === 'BatchFetch') {
      return runBatchFetch(ctx, node);
    }
  }
  // Classic runners on the same Kahn schedule.
  if (
    node.kind === 'Fetch' &&
    node.runIf == null &&
    node.resolveToWrite == null &&
    node.contextArguments == null
  ) {
    return executeFetchNode(node, ctx);
  }
  if (
    node.kind === 'BatchFetch' &&
    node.runIf == null &&
    node.resolveToBatch == null &&
    node.contextArguments == null
  ) {
    return executeBatchFetchNode(node, ctx);
  }
  if (node.kind === 'Island' && node.runIf == null) {
    return executeIslandNode(node, ctx);
  }
  return runOneNode(node as any, ctx);
}

/**
 * Run a syncTopo selection with the Router-shaped Kahn schedule.
 * Thin Fetch/BatchFetch when eligible; classic runners otherwise.
 */
export function executeRouterShapedSelection(
  execution: QueryPlanNodes,
  ctx: BackboneExecutionContext,
): MaybePromise<void> {
  // Exp-style plain bag: one root stamp; projection threads fromSubgraph.
  // Only when every hop is thin (leanWire) — mixed Island plans keep stamps.
  if (ctx.leanWire === true && (ctx.data as any)[OBJECT_SUBSCHEMA_SYMBOL] === undefined) {
    (ctx.data as any)[OBJECT_SUBSCHEMA_SYMBOL] = true;
  }
  const nodes = execution.nodes;
  // Precompute thin vs classic once (avoids getType / merge-entry probes per hop).
  const thin = nodes.map(n => nodeUsesThinRunner(n, ctx));
  const waits = execution.dependencies.waits.slice();
  const dependents = execution.dependencies.dependents;
  let running = 0;
  let deferred: { resolve: () => void; reject: (e: unknown) => void } | undefined;
  let syncError: unknown;

  const release = (index: number) => {
    for (const dep of dependents[index]!) {
      if (--waits[dep]! === 0) start(dep);
    }
  };
  const start = (index: number) => {
    let result: MaybePromise<void>;
    try {
      result = runNode(ctx, nodes[index]!, thin[index]!);
    } catch (e) {
      syncError = e;
      return;
    }
    if (!isPromise(result)) {
      release(index);
      return;
    }
    running++;
    result.then(
      () => {
        running--;
        release(index);
        if (!running) deferred?.resolve();
      },
      e => {
        syncError = e;
        deferred?.reject(e);
      },
    );
  };

  const ready: number[] = [];
  for (let i = 0; i < waits.length; i++) {
    if (waits[i] === 0) ready.push(i);
  }
  for (const i of ready) start(i);
  if (syncError) throw syncError;
  if (running) {
    return new Promise<void>((resolve, reject) => {
      deferred = { resolve, reject };
    });
  }
}
