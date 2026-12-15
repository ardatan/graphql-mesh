/**
 * Production Router-shaped execute body (Hive router-runtime executor.ts algorithms).
 *
 * Uses a Kahn schedule from Mesh dependsOn for syncTopo plans. Eligible
 * Fetch/BatchFetch hops run the thin flatten/deepMerge/reuseFrom path;
 * Island / resolveTo / fromContext / runIf / non-batched merge / ancestor
 * guards fall through to classic node runners on the same schedule
 * (controlled per-node fallback — no env flags).
 *
 * Ported algorithms:
 * - Kahn schedule from Mesh dependsOn (waits / dependents)
 * - mutable-path flatten walk (compiled collectors)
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
import { relocatedError, type ExecutionResult } from '@graphql-tools/utils';
import { handleMaybePromise, isPromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import { getBatchedMergeEntry, mergeArgsFromKeys } from '../mergeEntry.js';
import type {
  BackboneExecutionContext,
  PathSegment,
  QueryPlanNode,
  QueryPlanNodes,
} from '../types.js';
import {
  bindMergeNodeVariables,
  executeBatchFetchNode,
  matchEntityParent,
  projectRepresentations,
} from './batchFetchNode.js';
import { runOneNode } from './dataflow.js';
import { registerReuseProducer, tryReuseEntityIntoParent } from './entityReuse.js';
import { locateRootFieldErrors } from './errors.js';
import { getSubschemaExecutor } from './executors.js';
import { executeFetchNode } from './fetchNode.js';
import { compileFlattenCollector } from './flattenProgram.js';
import { executeIslandNode } from './islandNode.js';
import { leanStampRootValue } from './leanWire.js';
import { parentMatchesTypeGuard } from './typeGuards.js';
import { ensureUsedVariableValues, pickClientVariables } from './variables.js';

function entityTypeIsConcreteObject(ctx: BackboneExecutionContext, typeName: string): boolean {
  const t = ctx.schema.getType(typeName);
  // Interface/union entity hops use classic mergeEntityIntoParent (Cast fidelity).
  return isObjectType(t) && !isUnionType(t);
}

function stampEntity(parent: Record<string, any>, subschema: Subschema): void {
  (parent as any)[OBJECT_SUBSCHEMA_SYMBOL] = subschema;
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

function collectAtPaths(
  data: Record<string, any>,
  paths: PathSegment[][],
  typeName: string,
  ctx: BackboneExecutionContext,
  parentTypeGuard?: readonly string[],
): Array<Record<string, any>> {
  const chunk: Array<Record<string, any>> = [];
  compileFlattenCollector(paths).collect(data, chunk);
  const located: Array<Record<string, any>> = [];
  const seen = new Set<Record<string, any>>();
  for (const p of chunk) {
    if (!matchEntityParent(p, typeName, ctx.schema) || seen.has(p)) {
      continue;
    }
    if (!parentMatchesTypeGuard(p, parentTypeGuard, ctx.schema)) {
      continue;
    }
    seen.add(p);
    located.push(p);
  }
  return located;
}

/**
 * Plan-level gate: Router-shaped Kahn schedule owns this selection.
 * Per-node thin vs classic is decided by {@link nodeUsesThinRunner}.
 * Plans with abstract roots stay on classic syncTopo (type-error nullification
 * / possible-types fidelity — e.g. union-interface-distributed).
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
    // Ancestor guards need collectEntitiesWithAncestorsAtPath.
    if (node.ancestorTypeGuards != null) return false;
    if (node.entityTypeName != null) {
      if (!entityTypeIsConcreteObject(ctx, node.entityTypeName)) {
        return false;
      }
      if (getBatchedMergeEntry(node.subschema, node.entityTypeName) == null) {
        return false;
      }
    }
    // Abstract roots stay classic (shareable / child-type-mismatch fidelity).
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
    if (node.ancestorTypeGuards != null) return false;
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

function rootFieldReturnsAbstract(
  ctx: BackboneExecutionContext,
  node: Extract<QueryPlanNode, { kind: 'Fetch' }>,
): boolean {
  if (node.rootField == null) return false;
  const rootType =
    ctx.operation.operation === OperationTypeNode.QUERY
      ? ctx.schema.getQueryType()
      : ctx.operation.operation === OperationTypeNode.MUTATION
        ? ctx.schema.getMutationType()
        : ctx.schema.getSubscriptionType();
  if (rootType == null) {
    return true;
  }
  const field = rootType.getFields()[node.rootField.name.value];
  if (field == null) {
    return true;
  }
  return isAbstractType(getNamedType(field.type));
}

function pushResultErrors(
  ctx: BackboneExecutionContext,
  errors: readonly GraphQLError[] | undefined,
  rootField?: Extract<QueryPlanNode, { kind: 'Fetch' }>['rootField'],
  gatewayPaths?: ReadonlyArray<ReadonlyArray<string | number>>,
): void {
  if (!errors?.length) return;
  if (rootField != null) {
    const key = rootField.alias?.value ?? rootField.name.value;
    ctx.errors.push(...locateRootFieldErrors(errors, key, rootField));
    return;
  }
  if (gatewayPaths?.length) {
    for (const error of errors) {
      const gqlError =
        error instanceof GraphQLError
          ? error
          : new GraphQLError(
              typeof (error as any)?.message === 'string' ? (error as any).message : String(error),
            );
      const suffix = Array.isArray(gqlError.path) ? gqlError.path.slice(1) : [];
      for (const gatewayPath of gatewayPaths) {
        ctx.errors.push(relocatedError(gqlError, [...gatewayPath, ...suffix]));
      }
    }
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
        const stamped = leanStampRootValue(result.data, node.subschema);
        routerDeepMerge(ctx.data, stamped);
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
  let parents = collectAtPaths(
    ctx.data,
    node.flattenPaths,
    node.entityTypeName,
    ctx,
    node.parentTypeGuard,
  );
  parents = parents.filter(
    p =>
      !tryReuseEntityIntoParent(
        ctx,
        node.subschema,
        node.entityTypeName!,
        p,
        node.selectionSet as SelectionSetNode,
        undefined,
        node.reuseSelection,
        node.reuseFrom,
      ),
  );
  if (!parents.length) return;

  const projected = projectRepresentations(parents, node.subschema, node.entityTypeName);
  if (!projected || !node.document) {
    return executeFetchNode(node, ctx);
  }
  const { keys, parentKeyIndex, entry } = projected;
  if (!keys.length) return;

  const variables = bindMergeNodeVariables(
    mergeArgsFromKeys(entry as any, keys, node.subschema.schema),
    node.variableNames,
    ctx,
    node.mergeVariableName,
  );
  const executor = getSubschemaExecutor(node.subschema, ctx.contextValue);
  const fullEntry = getBatchedMergeEntry(node.subschema, node.entityTypeName)!;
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
        // Gateway paths only when remapping errors (hot path skips the walk).
        const located: Array<{
          entity: Record<string, any>;
          gatewayPath: Array<string | number>;
        }> = [];
        compileFlattenCollector(node.flattenPaths).collectWithPaths(ctx.data, located);
        const parentSet = new Set(parents);
        const gatewayPaths: Array<Array<string | number>> = [];
        for (const { entity, gatewayPath } of located) {
          if (parentSet.has(entity)) {
            gatewayPaths.push(gatewayPath);
          }
        }
        pushResultErrors(ctx, result.errors as GraphQLError[], undefined, gatewayPaths);
      }
      let entities = result.data?.[entry.fieldName];
      if (fullEntry.valuesFromResults != null && entities != null) {
        entities = fullEntry.valuesFromResults(entities, keys);
      }
      if (!Array.isArray(entities)) return;
      const produced: Array<Record<string, any>> = [];
      for (let i = 0; i < parents.length; i++) {
        const ki = parentKeyIndex[i]!;
        if (ki < 0) continue;
        const entity = entities[ki];
        if (entity instanceof Error) {
          ctx.errors.push(entity);
          continue;
        }
        if (entity == null || typeof entity !== 'object') continue;
        routerDeepMerge(parents[i], entity);
        stampEntity(parents[i]!, node.subschema);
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
    keyCount: number;
  }> = [];
  let mergeEntry: ReturnType<typeof getBatchedMergeEntry> = null;

  for (const a of node.aliases) {
    let parents = collectAtPaths(
      ctx.data,
      a.flattenPaths,
      a.entityTypeName,
      ctx,
      node.parentTypeGuard,
    );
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
        keyCount: 0,
      });
      continue;
    }
    // Mixed valuesFromResults across aliases: classic BatchFetch reshapes slices.
    if (mergeEntry != null && mergeEntry.valuesFromResults !== entry.valuesFromResults) {
      return executeBatchFetchNode(node, ctx);
    }
    mergeEntry = entry;
    const projected = projectRepresentations(parents, node.subschema, a.entityTypeName, entry);
    if (!projected) {
      return executeBatchFetchNode(node, ctx);
    }
    const keyOffset = allKeys.length;
    for (const k of projected.keys) allKeys.push(k);
    prepared.push({
      parents,
      parentKeyIndex: projected.parentKeyIndex,
      keyOffset,
      keyCount: projected.keys.length,
    });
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
        if (!prep.keyCount) continue;
        for (let i = 0; i < prep.parents.length; i++) {
          const ki = prep.parentKeyIndex[i]!;
          if (ki < 0) continue;
          const entity = entities[prep.keyOffset + ki];
          if (entity instanceof Error) {
            ctx.errors.push(entity);
            continue;
          }
          if (entity == null || typeof entity !== 'object') continue;
          routerDeepMerge(prep.parents[i], entity);
          stampEntity(prep.parents[i]!, node.subschema);
          produced.push(prep.parents[i]!);
        }
      }
      registerReuseProducer(ctx, node.id, produced);
    },
  );
}

function runNode(ctx: BackboneExecutionContext, node: QueryPlanNode): MaybePromise<void> {
  if (nodeUsesThinRunner(node, ctx)) {
    if (node.kind === 'Fetch') {
      return node.rootField ? runRootFetch(ctx, node) : runEntityFetch(ctx, node);
    }
    if (node.kind === 'BatchFetch') {
      return runBatchFetch(ctx, node);
    }
  }
  // Classic runners on the same Kahn schedule.
  // runIf / resolveTo / context BatchFetch must go through runOneNode so
  // evaluateRunIf and nested resolveTo dispatch stay intact.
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
  const nodes = execution.nodes;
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
      result = runNode(ctx, nodes[index]!);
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
