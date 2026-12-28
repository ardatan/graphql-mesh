/**
 * Lean schedule execute for syncTopo plans (plan-stamped hot path).
 *
 * Kahn schedule from Mesh dependsOn. Eligible Fetch/BatchFetch hops run the
 * thin flatten/deepMerge/reuseFrom path; Island / resolveTo / fromContext /
 * runIf / interface-union / non-batched merge fall through to classic node
 * runners on the same schedule (controlled per-node fallback).
 *
 * All-thin plans (`ctx.leanWire`): plain bag with one root OBJECT_SUBSCHEMA
 * stamp so wire projection threads fromSubgraph without per-object
 * writes/deletes.
 *
 * Schedule pieces:
 * - Kahn from Mesh dependsOn (waits / dependents)
 * - mutable-path flatten walk (Field segments + list auto-expand)
 * - in-place deepMerge into the data bag
 * - plan-stamped reuseFrom -> copy leaves from earlier producers
 */
import {
  getNamedType,
  GraphQLError,
  isAbstractType,
  isObjectType,
  isUnionType,
  OperationTypeNode,
  type SelectionSetNode,
} from 'graphql';
import { createBatchingExecutor } from '@graphql-tools/batch-execute';
import { OBJECT_SUBSCHEMA_SYMBOL, type Subschema } from '@graphql-tools/delegate';
import {
  getDefinedRootType,
  relocatedError,
  type ExecutionRequest,
  type ExecutionResult,
  type Executor,
} from '@graphql-tools/utils';
import { handleMaybePromise, isPromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import { getStitchingInfo as getStitchingInfoImport } from '../../getStitchingInfo.js';
import {
  getBatchedMergeEntry as getBatchedMergeEntryImport,
  mergeArgsFromKeys as mergeArgsFromKeysImport,
  restoreMergeFieldAliases as restoreMergeFieldAliasesImport,
  restoreMergeFieldErrorPath as restoreMergeFieldErrorPathImport,
} from '../mergeEntry.js';
import { parentWithStitchKeysAsFields as parentWithStitchKeysAsFieldsImport } from '../stitchKeyAlias.js';
import type {
  BackboneExecutionContext,
  PathSegment,
  QueryPlanNode,
  QueryPlanNodes,
  StitchBatchAlias,
} from '../types.js';
import {
  bindMergeNodeVariables as bindMergeNodeVariablesImport,
  executeBatchFetchNode as executeBatchFetchNodeImport,
  matchEntityParent as matchEntityParentImport,
} from './batchFetchNode.js';
import { runOneNode as runOneNodeImport } from './dataflow.js';
import {
  collectEntitiesAtPathWithPaths as collectEntitiesAtPathWithPathsImport,
  type ParentWithGatewayPath,
} from './entitiesAtPath.js';
import {
  isNullEntityParent as isNullEntityParentImport,
  markNullEntityKeys as markNullEntityKeysImport,
} from './entityBatch.js';
import {
  batchedKeyIdentity as batchedKeyIdentityImport,
  entityMergeKeyFieldNames as entityMergeKeyFieldNamesImport,
  registerReuseProducer as registerReuseProducerImport,
  tryReuseEntityIntoParent as tryReuseEntityIntoParentImport,
} from './entityReuse.js';
import {
  emitSatisfiabilityIfUnresolvable,
  errorFromFetchThrow as errorFromFetchThrowImport,
  locateRootFieldErrors as locateRootFieldErrorsImport,
  pushMergeFailureErrors as pushMergeFailureErrorsImport,
} from './errors.js';
import {
  awaitMaybePromises,
  getSubschemaExecutor as getSubschemaExecutorImport,
} from './executors.js';
import {
  executeFetchNode as executeFetchNodeImport,
  prefetchEntityFetch as prefetchEntityFetchImport,
} from './fetchNode.js';
import { executeIslandNode as executeIslandNodeImport } from './islandNode.js';
import { leanStampRootValue as leanStampRootValueImport } from './leanWire.js';
import { parentHasNullMergeKey } from './mergeKeys.js';
import { stampConcreteTypename } from './mergeResults.js';
import { prefetchPlanFor as prefetchPlanForImport } from './prefetchSchedule.js';
import {
  copyRuntimeTypenameMeta as copyRuntimeTypenameMetaImport,
  mergeRuntimeTypenameFrom as mergeRuntimeTypenameFromImport,
  readRuntimeTypename as readRuntimeTypenameImport,
  stampStitchTypenamesFromInjects as stampStitchTypenamesFromInjectsImport,
} from './runtimeTypename.js';
import { stampStitchKeysFromSelection as stampStitchKeysFromSelectionImport } from './stitchKeySelection.js';
import { applyValuesFromResultsOnce as applyValuesFromResultsOnceImport } from './valuesFromResults.js';
import {
  ensureUsedVariableValues as ensureUsedVariableValuesImport,
  pickClientVariables as pickClientVariablesImport,
} from './variables.js';

// Capture live ESM bindings once (vitest export-getter tax on sticky hot path).
const getStitchingInfo = getStitchingInfoImport;
const getBatchedMergeEntry = getBatchedMergeEntryImport;
const mergeArgsFromKeys = mergeArgsFromKeysImport;
const parentWithStitchKeysAsFields = parentWithStitchKeysAsFieldsImport;
const bindMergeNodeVariables = bindMergeNodeVariablesImport;
const executeBatchFetchNode = executeBatchFetchNodeImport;
const matchEntityParent = matchEntityParentImport;
const runOneNode = runOneNodeImport;
const collectEntitiesAtPathWithPaths = collectEntitiesAtPathWithPathsImport;
const markNullEntityKeys = markNullEntityKeysImport;
const isNullEntityParent = isNullEntityParentImport;
const batchedKeyIdentity = batchedKeyIdentityImport;
const entityMergeKeyFieldNames = entityMergeKeyFieldNamesImport;
const registerReuseProducer = registerReuseProducerImport;
const tryReuseEntityIntoParent = tryReuseEntityIntoParentImport;
const errorFromFetchThrow = errorFromFetchThrowImport;
const locateRootFieldErrors = locateRootFieldErrorsImport;
const pushMergeFailureErrors = pushMergeFailureErrorsImport;
const getSubschemaExecutor = getSubschemaExecutorImport;
const executeFetchNode = executeFetchNodeImport;
const prefetchEntityFetch = prefetchEntityFetchImport;
const executeIslandNode = executeIslandNodeImport;
const leanStampRootValue = leanStampRootValueImport;
const prefetchPlanFor = prefetchPlanForImport;
const copyRuntimeTypenameMeta = copyRuntimeTypenameMetaImport;
const mergeRuntimeTypenameFrom = mergeRuntimeTypenameFromImport;
const readRuntimeTypename = readRuntimeTypenameImport;
const stampStitchTypenamesFromInjects = stampStitchTypenamesFromInjectsImport;
const stampStitchKeysFromSelection = stampStitchKeysFromSelectionImport;
const ensureUsedVariableValues = ensureUsedVariableValuesImport;
const pickClientVariables = pickClientVariablesImport;

/** Stamp subschema on the merged object (wire projection fromSubgraph). */
function stampEntity(parent: Record<string, any>, subschema: Subschema): void {
  (parent as any)[OBJECT_SUBSCHEMA_SYMBOL] = subschema;
}

/** Own-property write so a `__proto__` response alias cannot rebind the bag. */
function setOwnDataField(data: Record<string, any>, key: string, value: unknown): void {
  Object.defineProperty(data, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

function entityTypeIsConcreteObject(ctx: BackboneExecutionContext, typeName: string): boolean {
  const t = ctx.schema.getType(typeName);
  // Object only - interface/union entity hops stay on classic Cast path.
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

/** In-place deepMerge into the data bag. */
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
    if (key === '__typename') {
      mergeRuntimeTypenameFrom(
        target as Record<string, unknown>,
        source as Record<string, unknown>,
      );
      continue;
    }
    target[key] = Object.hasOwn(target, key)
      ? routerDeepMerge(target[key], source[key])
      : source[key];
  }
  // Spread / assign drops non-enumerable RUNTIME_TYPENAME / client-owned marks.
  copyRuntimeTypenameMeta(source as Record<string, unknown>, target as Record<string, unknown>);
  return target;
}

/** Flatten walk over Field/List path segments. */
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

/** Happy-path parent collect — no gatewayPath alloc (matches master sticky Hz). */
function collectAtPaths(
  data: Record<string, any>,
  paths: PathSegment[][],
  typeName: string,
  ctx: BackboneExecutionContext,
): Array<Record<string, any>> {
  const located: Array<Record<string, any>> = [];
  const seen = new Set<Record<string, any>>();
  // Thin/leanWire hops are concrete objects only — skip schema.getType matching.
  const leanConcrete = ctx.leanWire === true;
  for (const path of paths) {
    const chunk: Array<Record<string, any>> = [];
    traverseFlattenPath(data, path, 0, chunk);
    for (const p of chunk) {
      const ok = leanConcrete
        ? readRuntimeTypename(p) === typeName
        : matchEntityParent(p, typeName, ctx.schema);
      if (ok && !seen.has(p)) {
        seen.add(p);
        located.push(p);
      }
    }
  }
  return located;
}

/** Error-path only: concrete gateway paths for remapping / merge failures. */
function collectAtPathsWithGateway(
  data: Record<string, any>,
  paths: PathSegment[][],
  typeName: string,
  ctx: BackboneExecutionContext,
): ParentWithGatewayPath[] {
  const located: ParentWithGatewayPath[] = [];
  const chunk: Array<{ entity: Record<string, any>; gatewayPath: Array<string | number> }> = [];
  for (const path of paths) {
    chunk.length = 0;
    // Read-only: do not promote non-null scalars into `{}` while mapping
    // gateway paths for errors (mixed-type list siblings must stay intact).
    collectEntitiesAtPathWithPaths(data, path, chunk, false);
    for (const { entity: p, gatewayPath } of chunk) {
      // Keep every distinct gateway path for a shared parent object so thin
      // error remapping reports each list position (dispatch still dedupes).
      if (matchEntityParent(p, typeName, ctx.schema)) {
        located.push({ parent: p, gatewayPath });
      }
    }
  }
  return located;
}

type GatewayPathMap = Map<Record<string, any>, Array<Array<string | number>>>;

function gatewayPathByParent(
  data: Record<string, any>,
  paths: PathSegment[][],
  typeName: string,
  ctx: BackboneExecutionContext,
): GatewayPathMap {
  const map: GatewayPathMap = new Map();
  for (const { parent, gatewayPath } of collectAtPathsWithGateway(data, paths, typeName, ctx)) {
    let list = map.get(parent);
    if (list == null) {
      list = [];
      map.set(parent, list);
    }
    list.push(gatewayPath);
  }
  return map;
}

function gatewayPathsFor(
  pathMap: GatewayPathMap,
  parent: Record<string, any>,
): Array<Array<string | number>> {
  return pathMap.get(parent) ?? [[]];
}

/**
 * Plan-level gate: lean schedule owns this syncTopo selection.
 * Per-node thin vs classic is decided by {@link nodeUsesThinRunner}.
 * Abstract roots stay on classic syncTopo (type-error nullification fidelity).
 */
export function planEnablesLeanSchedule(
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
    if ((node.rootFields?.length ?? 0) > 1) {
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
    // Keep thin for same-type nested multi-alias (federation sticky Hz). Classic
    // raw-batch in batchFetchNode still refuses those shapes; lean combined docs
    // match the prebuilt BatchFetch document the planner already attached.
    // Reject only when aliases disagree on valuesFromResults (one unwrap for the
    // combined payload).
    let sharedValuesFromResults: ((results: any, keys?: ReadonlyArray<any>) => any) | undefined;
    let haveShared = false;
    for (const a of node.aliases) {
      if (a.runIf != null) return false;
      if (a.contextArguments != null) return false;
      if (!entityTypeIsConcreteObject(ctx, a.entityTypeName)) {
        return false;
      }
      const entry = getBatchedMergeEntry(node.subschema, a.entityTypeName);
      if (entry == null) {
        return false;
      }
      if (!haveShared) {
        sharedValuesFromResults = entry.valuesFromResults;
        haveShared = true;
      } else if (entry.valuesFromResults !== sharedValuesFromResults) {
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

/**
 * Bind client variables for a root Fetch hop.
 * Omit `variables` when none are used — empty `{}` is noise for explain
 * plugins / onSubgraphExecute observers (HTTP serialize already drops it).
 */
function hopVariables(
  ctx: BackboneExecutionContext,
  variableNames: readonly string[] | undefined,
): Record<string, any> | undefined {
  const names = variableNames ?? [];
  if (!names.length) {
    return undefined;
  }
  ensureUsedVariableValues(names, ctx.variableValues, ctx.variableCoercers);
  return pickClientVariables(names, ctx);
}

/** True when some later node lists `id` in reuseFrom (skip unused producer lists). */
function reuseProducerIdsNeeded(nodes: readonly QueryPlanNode[]): Set<string> | null {
  let needed: Set<string> | null = null;
  for (const node of nodes) {
    const from = (node as { reuseFrom?: readonly string[] }).reuseFrom;
    if (!from?.length) continue;
    if (needed == null) needed = new Set();
    for (const id of from) needed.add(id);
  }
  return needed;
}

function runRootFetch(
  ctx: BackboneExecutionContext,
  node: Extract<QueryPlanNode, { kind: 'Fetch' }>,
  producerIdsNeeded?: Set<string> | null,
): MaybePromise<void> {
  // The classic runner reports the missing document.
  if (!node.document || !node.rootField) return executeFetchNode(node, ctx);
  const responseKey = node.rootField.alias?.value ?? node.rootField.name.value;
  const executor = getSubschemaExecutor(node.subschema, ctx.contextValue);
  const variables = hopVariables(ctx, node.variableNames);
  const writeRootThrowFailure = (err: unknown) => {
    ctx.errors.push(errorFromFetchThrow(err, node.subschema, responseKey, node.rootField!));
    if (!Object.prototype.hasOwnProperty.call(ctx.data, responseKey)) {
      setOwnDataField(ctx.data, responseKey, null);
    }
  };
  return handleMaybePromise(
    () =>
      executor({
        document: node.document!,
        variables,
        context: ctx.contextValue,
        rootValue: node.subschema.rootValue ?? ctx.rootValue,
        operationType: OperationTypeNode.QUERY,
        operationName: ctx.operation.name?.value,
        signal: ctx.signal,
        subgraphName: node.subschema.name,
      }) as MaybePromise<ExecutionResult>,
    (result: ExecutionResult) => {
      if (result.errors?.length) {
        pushResultErrors(ctx, result.errors as GraphQLError[], node.rootField!);
      }
      if (result.data && typeof result.data === 'object') {
        stampStitchTypenamesFromInjects(
          (result.data as any)[responseKey],
          node.stitchTypenameInjects,
          ctx.schema,
        );
        // Entity hops match parents by type, also when the subgraph leaves out
        // `__typename`.
        const rootType = getDefinedRootType(ctx.schema, ctx.operation.operation);
        const returnType = rootType.getFields()[node.rootField!.name.value]?.type;
        if (returnType != null) {
          stampConcreteTypename((result.data as any)[responseKey], returnType);
        }
        if (ctx.leanWire === true) {
          // Single root field hop: assign into the plain bag (no deepMerge walk).
          // Shared-root Parallel: do not replace an existing non-null with null —
          // match mergeRootValues / classic routerDeepMerge preservation.
          const v = (result.data as any)[responseKey];
          const existing = Object.prototype.hasOwnProperty.call(ctx.data, responseKey)
            ? ctx.data[responseKey]
            : undefined;
          if (existing != null && v != null) {
            routerDeepMerge(ctx.data, result.data);
          } else if (v !== undefined && !(existing != null && v == null)) {
            setOwnDataField(ctx.data, responseKey, v);
          }
        } else {
          const payload = leanStampRootValue(result.data, node.subschema);
          routerDeepMerge(ctx.data, payload);
        }
        // Classic Fetch stamps after merge; lean root assign must too so
        // downstream thin entity hops can prefer planner injects over aliases.
        if (
          node.stitchKeyInjects != null &&
          Object.prototype.hasOwnProperty.call(ctx.data, responseKey)
        ) {
          stampStitchKeysFromSelection(ctx.data[responseKey], node.stitchKeyInjects, ctx.schema);
        }
        if (node.id && (producerIdsNeeded == null || producerIdsNeeded.has(node.id))) {
          const roots: Array<Record<string, any>> = [];
          const v = (result.data as any)[responseKey];
          if (Array.isArray(v)) {
            for (const item of v) {
              if (item != null && typeof item === 'object') roots.push(item);
            }
          } else if (v != null && typeof v === 'object') {
            roots.push(v);
          }
          registerReuseProducer(ctx, node.id, roots);
        }
      } else if (
        result.errors?.length &&
        !Object.prototype.hasOwnProperty.call(ctx.data, responseKey)
      ) {
        setOwnDataField(ctx.data, responseKey, null);
      }
    },
    writeRootThrowFailure,
  );
}

type ThinBatchPrep = {
  parents: Array<Record<string, any>>;
  /** Lazily filled when errors need concrete gateway paths. */
  pathMap: GatewayPathMap | null;
  flattenPaths: PathSegment[][];
  entityTypeName: string;
  parentKeyIndex: number[];
  keyOffset: number;
  selectionSet: SelectionSetNode;
  leafKeySelection: Extract<QueryPlanNode, { kind: 'Fetch' }>['leafKeySelection'];
  fieldAliasRestore?: Extract<
    QueryPlanNode,
    { kind: 'BatchFetch' }
  >['aliases'][number]['fieldAliasRestore'];
};

function ensurePrepPathMap(ctx: BackboneExecutionContext, prep: ThinBatchPrep): void {
  if (prep.pathMap != null) {
    return;
  }
  prep.pathMap = gatewayPathByParent(ctx.data, prep.flattenPaths, prep.entityTypeName, ctx);
}

const applyValuesFromResultsOnce = applyValuesFromResultsOnceImport;

function remapThinBatchErrors(
  ctx: BackboneExecutionContext,
  errors: readonly GraphQLError[],
  mergeField: string,
  preps: readonly ThinBatchPrep[],
  keyIndicesWithLeafErrors: Set<number>,
  /** null = positional identity; missing raw slot = keep original path. */
  rawToKeyIndices: Map<number, number[]> | null,
): void {
  for (const error of errors) {
    const path = error.path;
    if (path?.length && path[0] === mergeField && typeof path[1] === 'number') {
      const rawIdx = path[1] as number;
      const absKeyIndices =
        rawToKeyIndices == null ? [rawIdx] : (rawToKeyIndices.get(rawIdx) ?? []);
      if (absKeyIndices.length === 0) {
        // Provenance unavailable after valuesFromResults: keep the subgraph path.
        ctx.errors.push(error);
        continue;
      }
      let remapped = false;
      for (const absKeyIdx of absKeyIndices) {
        for (const prep of preps) {
          if (!prep.parents.length) continue;
          const localKi = absKeyIdx - prep.keyOffset;
          if (localKi < 0) continue;
          for (let i = 0; i < prep.parents.length; i++) {
            if (prep.parentKeyIndex[i] !== localKi) {
              continue;
            }
            ensurePrepPathMap(ctx, prep);
            const parent = prep.parents[i]!;
            for (const gatewayPrefix of gatewayPathsFor(prep.pathMap!, parent)) {
              if (path.length === 2) {
                const parentTypeName = parent.__typename;
                pushMergeFailureErrors(
                  ctx,
                  error,
                  gatewayPrefix,
                  prep.selectionSet,
                  typeof parentTypeName === 'string' ? parentTypeName : undefined,
                  prep.leafKeySelection,
                );
                keyIndicesWithLeafErrors.add(absKeyIdx);
              } else {
                ctx.errors.push(
                  relocatedError(error, [
                    ...gatewayPrefix,
                    ...restoreMergeFieldErrorPathImport(path.slice(2), prep.fieldAliasRestore),
                  ]),
                );
              }
            }
            remapped = true;
          }
        }
      }
      if (!remapped) {
        ctx.errors.push(error);
      }
    } else if (path?.length === 1 && path[0] === mergeField) {
      for (const prep of preps) {
        ensurePrepPathMap(ctx, prep);
        for (let i = 0; i < prep.parents.length; i++) {
          if (prep.parentKeyIndex[i]! < 0) {
            continue;
          }
          const parent = prep.parents[i]!;
          const parentTypeName = parent.__typename;
          for (const gatewayPrefix of gatewayPathsFor(prep.pathMap!, parent)) {
            pushMergeFailureErrors(
              ctx,
              error,
              gatewayPrefix,
              prep.selectionSet,
              typeof parentTypeName === 'string' ? parentTypeName : undefined,
              prep.leafKeySelection,
            );
          }
        }
      }
    } else {
      ctx.errors.push(error);
    }
  }
}

/**
 * Reject keys whose configured merge-key fields are null (incl. after
 * markNullEntityKeys). Nullable callback metadata outside those fields is OK.
 */
function mergeKeyHasNullField(
  key: unknown,
  mergeKeyNames: ReadonlySet<string> | readonly string[],
): boolean {
  if (key == null || typeof key !== 'object') {
    return false;
  }
  const rec = key as Record<string, unknown>;
  for (const name of mergeKeyNames) {
    if (rec[name] === null) {
      return true;
    }
  }
  return false;
}

function thinMergeKeyNames(
  nodeSubschema: Subschema,
  entityTypeName: string,
  destinationMergeKeyNames: readonly string[] | undefined,
): ReadonlySet<string> | readonly string[] {
  // Destination key names only — allMergeKeyNames is the union across every
  // merge config and would skip valid keys that hold null for another schema.
  if (destinationMergeKeyNames != null && destinationMergeKeyNames.length > 0) {
    return destinationMergeKeyNames;
  }
  return entityMergeKeyFieldNames(nodeSubschema, entityTypeName);
}

/** Reports the fields of parents that miss a merge key, as classic runners do. */
function reportMissingMergeKeys(
  ctx: BackboneExecutionContext,
  subschema: Subschema,
  target: Pick<
    StitchBatchAlias,
    'entityTypeName' | 'selectionSet' | 'flattenPaths' | 'leafKeySelection' | 'mergeKeyNames'
  >,
  parents: ReadonlyArray<Record<string, any>>,
): void {
  const { entityTypeName, mergeKeyNames } = target;
  const mergedTypeInfo = getStitchingInfo(ctx.schema)?.mergedTypes[entityTypeName];
  if (mergedTypeInfo == null || !mergeKeyNames?.length) return;
  const pathMap = gatewayPathByParent(ctx.data, target.flattenPaths, entityTypeName, ctx);
  for (const parent of parents) {
    // A null key means that the entity does not exist, which is not an error.
    if (parentHasNullMergeKey(parent, mergeKeyNames)) continue;
    for (const path of gatewayPathsFor(pathMap, parent)) {
      emitSatisfiabilityIfUnresolvable(
        ctx,
        parent,
        subschema,
        entityTypeName,
        target.selectionSet,
        path,
        mergedTypeInfo,
        target.leafKeySelection,
        mergeKeyNames,
      );
    }
  }
}

/** In-place assign when source keys are absent on target (fed entity hops). */
function leanAssignEntityFields(parent: Record<string, any>, entity: Record<string, any>): void {
  // Caller stamps planner-marked private aliases via selection before assign.
  let overlap = false;
  for (const key in entity) {
    if (key === '__typename' || key === '__proto__') {
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(parent, key)) {
      overlap = true;
      break;
    }
  }
  if (!overlap) {
    for (const key in entity) {
      if (key === '__proto__') continue;
      if (key === '__typename') {
        mergeRuntimeTypenameFrom(parent, entity);
        continue;
      }
      parent[key] = entity[key];
    }
    copyRuntimeTypenameMeta(entity, parent);
    return;
  }
  routerDeepMerge(parent, entity);
}

function runEntityFetch(
  ctx: BackboneExecutionContext,
  node: Extract<QueryPlanNode, { kind: 'Fetch' }>,
  producerIdsNeeded?: Set<string> | null,
  joinedExecutor?: Executor,
): MaybePromise<void> {
  if (!node.entityTypeName || !node.flattenPaths?.length) return;
  // Fuse collect + reuseFrom filter (one pass).
  const collected = collectAtPaths(ctx.data, node.flattenPaths, node.entityTypeName, ctx);
  const emptySelection = node.selectionSet as SelectionSetNode;
  const parents: Array<Record<string, any>> = [];
  for (const p of collected) {
    if (
      !tryReuseEntityIntoParent(
        ctx,
        node.subschema,
        node.entityTypeName!,
        p,
        emptySelection,
        undefined,
        node.reuseSelection,
        node.reuseFrom,
      )
    ) {
      parents.push(p);
    }
  }
  if (!parents.length) return;

  const entry = getBatchedMergeEntry(node.subschema, node.entityTypeName);
  // Controlled fallback: non-batched merge stays on classic Fetch.
  if (!entry || !node.document) {
    return executeFetchNode(node, ctx);
  }

  const keys: any[] = [];
  const identityToIndex = new Map<string, number>();
  const parentKeyIndex = new Array<number>(parents.length);
  const mergeKeyNames = thinMergeKeyNames(node.subschema, node.entityTypeName!, node.mergeKeyNames);
  let withoutKey: Array<Record<string, any>> | undefined;
  for (let i = 0; i < parents.length; i++) {
    const parent = parents[i]!;
    // Prior hop marked this entity unavailable — skip before key()/submit so a
    // renaming key callback cannot push null into batch arguments (CR4).
    if (isNullEntityParent(parent)) {
      parentKeyIndex[i] = -1;
      continue;
    }
    // Prefer planner-stamped merge keys over a same-named client alias on the
    // parent — even when this leaf node has no stitchKeyInjects of its own
    // (classic entityBatch / batchFetch always read stamped keys).
    const key = entry.key(parentWithStitchKeysAsFields(parent));
    if (key == null || mergeKeyHasNullField(key, mergeKeyNames)) {
      parentKeyIndex[i] = -1;
      (withoutKey ??= []).push(parent);
      continue;
    }
    // Match classic entityBatch: no `{ __typename, ...key }` alloc per parent.
    const identity = batchedKeyIdentity(entry, key);
    let idx = identityToIndex.get(identity);
    if (idx == null) {
      idx = keys.length;
      identityToIndex.set(identity, idx);
      keys.push(key);
    }
    parentKeyIndex[i] = idx;
  }
  if (withoutKey) {
    reportMissingMergeKeys(
      ctx,
      node.subschema,
      {
        entityTypeName: node.entityTypeName,
        selectionSet: node.selectionSet,
        flattenPaths: node.flattenPaths,
        leafKeySelection: node.leafKeySelection,
        mergeKeyNames: node.mergeKeyNames,
      },
      withoutKey,
    );
  }
  if (!keys.length) return;

  const variables = bindMergeNodeVariables(
    mergeArgsFromKeys(entry, keys, node.subschema.schema),
    node.variableNames,
    ctx,
    node.mergeVariableName,
  );
  const executor = joinedExecutor ?? getSubschemaExecutor(node.subschema, ctx.contextValue);
  let pathMap: GatewayPathMap | null = null;
  const ensurePaths = () => {
    if (pathMap == null) {
      pathMap = gatewayPathByParent(ctx.data, node.flattenPaths!, node.entityTypeName!, ctx);
    }
    return pathMap;
  };
  let stitchingInfo: ReturnType<typeof getStitchingInfo> | undefined;
  return handleMaybePromise(
    () =>
      executor({
        document: node.document!,
        variables,
        context: ctx.contextValue,
        rootValue: node.subschema.rootValue ?? ctx.rootValue,
        operationType: OperationTypeNode.QUERY,
        operationName: ctx.operation.name?.value,
        signal: ctx.signal,
        subgraphName: node.subschema.name,
        noFiles: !node.variableNames?.length,
      } as ExecutionRequest) as MaybePromise<ExecutionResult>,
    (result: ExecutionResult) => {
      const keyIndicesWithLeafErrors = new Set<number>();
      let entities = result.data?.[entry.fieldName];
      const hasErrors = !!result.errors?.length;
      const applied = applyValuesFromResultsOnce(
        entry.valuesFromResults,
        entities,
        keys,
        hasErrors,
      );
      entities = applied.entities;
      if (hasErrors) {
        remapThinBatchErrors(
          ctx,
          result.errors as GraphQLError[],
          entry.fieldName,
          [
            {
              parents,
              pathMap: null,
              flattenPaths: node.flattenPaths!,
              entityTypeName: node.entityTypeName!,
              parentKeyIndex,
              keyOffset: 0,
              selectionSet: node.selectionSet,
              leafKeySelection: node.leafKeySelection,
            },
          ],
          keyIndicesWithLeafErrors,
          applied.rawToKeyIndices,
        );
      }
      if (!Array.isArray(entities)) return;
      const produced: Array<Record<string, any>> = [];
      for (let i = 0; i < parents.length; i++) {
        const ki = parentKeyIndex[i]!;
        if (ki < 0) continue;
        const entity = entities[ki];
        const parent = parents[i]!;
        if (entity instanceof Error) {
          const parentTypeName = parent.__typename;
          for (const gatewayPrefix of gatewayPathsFor(ensurePaths(), parent)) {
            pushMergeFailureErrors(
              ctx,
              entity,
              gatewayPrefix,
              node.selectionSet,
              typeof parentTypeName === 'string' ? parentTypeName : undefined,
              node.leafKeySelection,
            );
          }
          continue;
        }
        if (entity == null || typeof entity !== 'object') {
          if (keyIndicesWithLeafErrors.has(ki)) {
            continue;
          }
          if (stitchingInfo === undefined) {
            stitchingInfo = getStitchingInfo(ctx.schema);
          }
          markNullEntityKeys(
            parent,
            node.subschema,
            node.entityTypeName!,
            stitchingInfo,
            node.selectionSet,
            node.nullEntityLeafNames,
            node.allMergeKeyNames,
          );
          continue;
        }
        stampStitchTypenamesFromInjects(entity, node.stitchTypenameInjects, ctx.schema);
        if (ctx.leanWire === true) {
          leanAssignEntityFields(parent, entity);
        } else {
          routerDeepMerge(parent, entity);
          stampEntity(parent, node.subschema);
        }
        if (node.stitchKeyInjects != null) {
          stampStitchKeysFromSelection(parent, node.stitchKeyInjects, ctx.schema);
        }
        produced.push(parent);
      }
      if (node.id && (producerIdsNeeded == null || producerIdsNeeded.has(node.id))) {
        registerReuseProducer(ctx, node.id, produced);
      }
    },
    err => {
      const paths = ensurePaths();
      for (let i = 0; i < parents.length; i++) {
        // Parents with no projected key were never submitted — do not invent
        // per-entity transport errors for them.
        if (parentKeyIndex[i]! < 0) {
          continue;
        }
        const parent = parents[i]!;
        const parentTypeName = parent.__typename;
        for (const gatewayPrefix of gatewayPathsFor(paths, parent)) {
          pushMergeFailureErrors(
            ctx,
            err,
            gatewayPrefix,
            node.selectionSet,
            typeof parentTypeName === 'string' ? parentTypeName : undefined,
            node.leafKeySelection,
          );
        }
      }
    },
  );
}

/** Joins the requests of one merged fetch into a single operation. */
function createJoinedExecutor(executor: Executor): Executor {
  const joined = createBatchingExecutor(executor);
  const unlocated = new Set<GraphQLError>();
  return request =>
    handleMaybePromise(
      () => joined(request) as MaybePromise<ExecutionResult>,
      result => {
        // Splitting copies an error without a path to every request. Keep one.
        const errors = result.errors?.filter(
          error => error.path != null || (!unlocated.has(error) && unlocated.add(error)),
        );
        return errors?.length === result.errors?.length ? result : { ...result, errors };
      },
    );
}

/**
 * Aliases with different merge fields have no combined document. Each one runs
 * as its own entity Fetch, and the requests are joined when the plan allows it.
 */
function runAliasFetches(
  ctx: BackboneExecutionContext,
  node: Extract<QueryPlanNode, { kind: 'BatchFetch' }>,
  producerIdsNeeded?: Set<string> | null,
): MaybePromise<void> {
  // A subschema with `batch` already joins requests of the same tick.
  const joinedExecutor =
    node.joinAliasDocuments && !node.subschema.batch
      ? createJoinedExecutor(getSubschemaExecutor(node.subschema, ctx.contextValue))
      : undefined;
  return awaitMaybePromises(
    node.aliases.map(alias =>
      runEntityFetch(
        ctx,
        {
          kind: 'Fetch',
          id: node.id,
          subschema: node.subschema,
          reuseFrom: node.reuseFrom,
          entityTypeName: alias.entityTypeName,
          selectionSet: alias.selectionSet,
          flattenPaths: alias.flattenPaths,
          document: alias.document,
          variableNames: alias.variableNames,
          mergeVariableName: alias.mergeVariableName,
          leafOnly: alias.leafOnly,
          leafKeySelection: alias.leafKeySelection,
          reuseSelection: alias.reuseSelection,
          stitchKeyInjects: alias.stitchKeyInjects,
          stitchTypenameInjects: alias.stitchTypenameInjects,
          nullEntityLeafNames: alias.nullEntityLeafNames,
          mergeKeyNames: alias.mergeKeyNames,
          allMergeKeyNames: alias.allMergeKeyNames,
        },
        producerIdsNeeded,
        joinedExecutor,
      ),
    ),
  );
}

function runBatchFetch(
  ctx: BackboneExecutionContext,
  node: Extract<QueryPlanNode, { kind: 'BatchFetch' }>,
  producerIdsNeeded?: Set<string> | null,
): MaybePromise<void> {
  if (!node.document) {
    return runAliasFetches(ctx, node, producerIdsNeeded);
  }
  const allKeys: any[] = [];
  const prepared: Array<{
    parents: Array<Record<string, any>>;
    pathMap: GatewayPathMap | null;
    parentKeyIndex: number[];
    keyOffset: number;
    entry: NonNullable<ReturnType<typeof getBatchedMergeEntry>>;
    alias: (typeof node.aliases)[number];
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
        pathMap: null,
        parentKeyIndex: [],
        keyOffset: allKeys.length,
        entry: entry as any,
        alias: a,
      });
      continue;
    }
    if (mergeEntry == null) mergeEntry = entry;
    const keys: any[] = [];
    const identityToIndex = new Map<string, number>();
    const parentKeyIndex = new Array<number>(parents.length);
    const mergeKeyNames = thinMergeKeyNames(node.subschema, a.entityTypeName, a.mergeKeyNames);
    let withoutKey: Array<Record<string, any>> | undefined;
    for (let i = 0; i < parents.length; i++) {
      const parent = parents[i]!;
      if (isNullEntityParent(parent)) {
        parentKeyIndex[i] = -1;
        continue;
      }
      // Same as thin Fetch: stamped keys win over client aliases on the parent.
      const key = entry.key(parentWithStitchKeysAsFields(parent));
      if (key == null || mergeKeyHasNullField(key, mergeKeyNames)) {
        parentKeyIndex[i] = -1;
        (withoutKey ??= []).push(parent);
        continue;
      }
      const identity = batchedKeyIdentity(entry, key);
      let idx = identityToIndex.get(identity);
      if (idx == null) {
        idx = keys.length;
        identityToIndex.set(identity, idx);
        keys.push(key);
      }
      parentKeyIndex[i] = idx;
    }
    if (withoutKey) reportMissingMergeKeys(ctx, node.subschema, a, withoutKey);
    const keyOffset = allKeys.length;
    for (const k of keys) allKeys.push(k);
    prepared.push({
      parents,
      pathMap: null,
      parentKeyIndex,
      keyOffset,
      entry,
      alias: a,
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
  let stitchingInfo: ReturnType<typeof getStitchingInfo> | undefined;
  return handleMaybePromise(
    () =>
      executor({
        document: node.document!,
        variables,
        context: ctx.contextValue,
        rootValue: node.subschema.rootValue ?? ctx.rootValue,
        operationType: OperationTypeNode.QUERY,
        operationName: ctx.operation.name?.value,
        signal: ctx.signal,
        subgraphName: node.subschema.name,
        noFiles: !node.variableNames?.length,
      } as ExecutionRequest) as MaybePromise<ExecutionResult>,
    (result: ExecutionResult) => {
      const keyIndicesWithLeafErrors = new Set<number>();
      let entities = result.data?.[fieldName];
      const hasErrors = !!result.errors?.length;
      const applied = applyValuesFromResultsOnce(
        mergeEntry!.valuesFromResults,
        entities,
        allKeys,
        hasErrors,
      );
      entities = applied.entities;
      if (hasErrors) {
        remapThinBatchErrors(
          ctx,
          result.errors as GraphQLError[],
          fieldName,
          prepared.map(prep => ({
            parents: prep.parents,
            pathMap: prep.pathMap,
            flattenPaths: prep.alias.flattenPaths,
            entityTypeName: prep.alias.entityTypeName,
            parentKeyIndex: prep.parentKeyIndex,
            keyOffset: prep.keyOffset,
            selectionSet: prep.alias.selectionSet,
            leafKeySelection: prep.alias.leafKeySelection,
            fieldAliasRestore: prep.alias.fieldAliasRestore,
          })),
          keyIndicesWithLeafErrors,
          applied.rawToKeyIndices,
        );
      }
      if (!Array.isArray(entities)) return;
      const produced: Array<Record<string, any>> = [];
      for (const prep of prepared) {
        if (!prep.parents.length) continue;
        for (let i = 0; i < prep.parents.length; i++) {
          const ki = prep.parentKeyIndex[i]!;
          if (ki < 0) continue;
          const absIdx = prep.keyOffset + ki;
          const entity = entities[absIdx];
          const parent = prep.parents[i]!;
          if (entity instanceof Error) {
            if (prep.pathMap == null) {
              prep.pathMap = gatewayPathByParent(
                ctx.data,
                prep.alias.flattenPaths,
                prep.alias.entityTypeName,
                ctx,
              );
            }
            const parentTypeName = parent.__typename;
            for (const gatewayPrefix of gatewayPathsFor(prep.pathMap, parent)) {
              pushMergeFailureErrors(
                ctx,
                entity,
                gatewayPrefix,
                prep.alias.selectionSet,
                typeof parentTypeName === 'string' ? parentTypeName : undefined,
                prep.alias.leafKeySelection,
              );
            }
            continue;
          }
          if (entity == null || typeof entity !== 'object') {
            if (keyIndicesWithLeafErrors.has(absIdx)) {
              continue;
            }
            if (stitchingInfo === undefined) {
              stitchingInfo = getStitchingInfo(ctx.schema);
            }
            markNullEntityKeys(
              parent,
              node.subschema,
              prep.alias.entityTypeName,
              stitchingInfo,
              undefined,
              prep.alias.nullEntityLeafNames,
              prep.alias.allMergeKeyNames,
            );
            continue;
          }
          restoreMergeFieldAliasesImport(entity, prep.alias.fieldAliasRestore);
          stampStitchTypenamesFromInjects(entity, prep.alias.stitchTypenameInjects, ctx.schema);
          if (ctx.leanWire === true) {
            leanAssignEntityFields(parent, entity);
          } else {
            routerDeepMerge(parent, entity);
            stampEntity(parent, node.subschema);
          }
          if (prep.alias.stitchKeyInjects != null) {
            stampStitchKeysFromSelection(parent, prep.alias.stitchKeyInjects, ctx.schema);
          }
          produced.push(parent);
        }
      }
      if (node.id && (producerIdsNeeded == null || producerIdsNeeded.has(node.id))) {
        registerReuseProducer(ctx, node.id, produced);
      }
    },
    err => {
      for (const prep of prepared) {
        if (!prep.parents.length) continue;
        if (prep.pathMap == null) {
          prep.pathMap = gatewayPathByParent(
            ctx.data,
            prep.alias.flattenPaths,
            prep.alias.entityTypeName,
            ctx,
          );
        }
        for (let i = 0; i < prep.parents.length; i++) {
          if (prep.parentKeyIndex[i]! < 0) {
            continue;
          }
          const parent = prep.parents[i]!;
          const parentTypeName = parent.__typename;
          for (const gatewayPrefix of gatewayPathsFor(prep.pathMap, parent)) {
            pushMergeFailureErrors(
              ctx,
              err,
              gatewayPrefix,
              prep.alias.selectionSet,
              typeof parentTypeName === 'string' ? parentTypeName : undefined,
              prep.alias.leafKeySelection,
            );
          }
        }
      }
    },
  );
}

function runNode(
  ctx: BackboneExecutionContext,
  node: QueryPlanNode,
  thinRunner: boolean,
  producerIdsNeeded?: Set<string> | null,
): MaybePromise<void> {
  if (thinRunner) {
    if (node.kind === 'Fetch') {
      return node.rootField
        ? runRootFetch(ctx, node, producerIdsNeeded)
        : runEntityFetch(ctx, node, producerIdsNeeded);
    }
    if (node.kind === 'BatchFetch') {
      return runBatchFetch(ctx, node, producerIdsNeeded);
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
 * Run a syncTopo selection with the lean Kahn schedule.
 * Thin Fetch/BatchFetch when eligible; classic runners otherwise.
 * Honors prefetchDependsOn (same as classic Kahn) so inventory can overlap reviews.
 */
export function executeLeanScheduleSelection(
  execution: QueryPlanNodes,
  ctx: BackboneExecutionContext,
  /** Precomputed thin flags from {@link executeQueryPlanSelection}; recomputed when omitted. */
  thinFlags?: readonly boolean[],
): MaybePromise<void> {
  // Plain bag: one root stamp; projection threads fromSubgraph.
  // Only when every hop is thin (leanWire) - mixed Island plans keep stamps.
  if (ctx.leanWire === true && (ctx.data as any)[OBJECT_SUBSCHEMA_SYMBOL] === undefined) {
    (ctx.data as any)[OBJECT_SUBSCHEMA_SYMBOL] = true;
  }
  const nodes = execution.nodes;
  const thin =
    thinFlags != null && thinFlags.length === nodes.length
      ? thinFlags
      : nodes.map(n => nodeUsesThinRunner(n, ctx));
  // Only register producers for ids listed in some reuseFrom.
  const producerIdsNeeded = reuseProducerIdsNeeded(nodes);
  const waits = execution.dependencies.waits.slice();
  const dependents = execution.dependencies.dependents;
  // Prefetch overlaps inventory with reviews (Hive GW). After a completed
  // prefetch, start() uses classic Fetch so hash tryReuse can skip the second
  // inventory HTTP.
  const prefetch = prefetchPlanFor(execution);
  const prefetchWaits = prefetch ? prefetch.waits.slice() : null;
  // 0 = idle/skipped, 1 = finished, 2 = in flight
  const prefetchDone = prefetch ? new Uint8Array(nodes.length) : null;
  // 0 = not started, 1 = finished, 2 = in flight
  const nodeDone = new Uint8Array(nodes.length);
  let running = 0;
  let deferred: { resolve: () => void; reject: (e: unknown) => void } | undefined;
  let syncError: unknown;

  const fail = (e: unknown) => {
    if (syncError === undefined) syncError = e;
    deferred?.reject(e);
  };

  const settleIfIdle = () => {
    if (!running) {
      if (syncError !== undefined) {
        deferred?.reject(syncError);
      } else {
        deferred?.resolve();
      }
    }
  };

  const startPrefetch = (index: number) => {
    if (!prefetch || !prefetchWaits || !prefetchDone) return;
    if (prefetchDone[index] !== 0 || nodeDone[index] !== 0) return;
    if (prefetchWaits[index]! > 0) return;
    const node = nodes[index]!;
    if (node.kind !== 'Fetch') {
      prefetchDone[index] = 1;
      return;
    }
    prefetchDone[index] = 2;
    let result: MaybePromise<void>;
    try {
      result = prefetchEntityFetch(node, ctx);
    } catch (e) {
      fail(e);
      return;
    }
    if (!isPromise(result)) {
      prefetchDone[index] = 1;
      if (waits[index] === 0) start(index);
      return;
    }
    running++;
    result.then(
      () => {
        prefetchDone[index] = 1;
        running--;
        if (waits[index] === 0) start(index);
        settleIfIdle();
      },
      e => {
        fail(e);
      },
    );
  };

  const release = (index: number) => {
    nodeDone[index] = 1;
    for (const dep of dependents[index]!) {
      if (--waits[dep]! === 0) start(dep);
    }
    if (prefetch && prefetchWaits) {
      for (const d of prefetch.release[index]!) {
        if (--prefetchWaits[d]! === 0) startPrefetch(d);
      }
    }
  };

  const start = (index: number) => {
    if (nodeDone[index] !== 0) return;
    // Prefer finishing an in-flight prefetch before the real node so the
    // reuse cache is warm (and we never double-fetch the same entities).
    if (prefetchDone && prefetchDone[index] === 2) return;
    // Real node supersedes an idle prefetch for this index.
    if (prefetchDone && prefetchDone[index] === 0) {
      prefetchDone[index] = 1;
    }
    nodeDone[index] = 2;
    let result: MaybePromise<void>;
    try {
      const node = nodes[index]!;
      // After a completed prefetch, run classic Fetch so hash tryReuse (seeded
      // by prefetch) can skip the second inventory HTTP - thin runner path was
      // still re-fetching nested Product parents over Hive GW HTTP.
      result =
        prefetchDone?.[index] === 1 &&
        node.kind === 'Fetch' &&
        node.prefetchDependsOn != null &&
        node.prefetchDependsOn.length > 0
          ? executeFetchNode(node, ctx)
          : runNode(ctx, node, thin[index]!, producerIdsNeeded);
    } catch (e) {
      fail(e);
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
        settleIfIdle();
      },
      e => {
        fail(e);
      },
    );
  };

  const ready: number[] = [];
  for (let i = 0; i < waits.length; i++) {
    if (waits[i] === 0) ready.push(i);
  }
  for (const i of ready) start(i);
  if (prefetch) {
    for (const i of prefetch.indices) {
      if (prefetchWaits![i] === 0) startPrefetch(i);
    }
  }
  if (syncError) throw syncError;
  if (running) {
    return new Promise<void>((resolve, reject) => {
      deferred = { resolve, reject };
    });
  }
}
