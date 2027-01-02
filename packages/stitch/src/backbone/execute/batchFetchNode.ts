import { isInterfaceType, isObjectType, isUnionType, OperationTypeNode } from 'graphql';
import type { FieldNode, GraphQLInterfaceType, GraphQLSchema } from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import {
  getDirectiveExtensions,
  isDangerousObjectKey,
  type ExecutionRequest,
  type ExecutionResult,
} from '@graphql-tools/utils';
import { handleMaybePromise } from '@whatwg-node/promise-helpers';
import type { MaybePromise } from '@whatwg-node/promise-helpers';
import { getStitchingInfo } from '../../getStitchingInfo.js';
import { getBatchedMergeEntry, restoreMergeFieldAliases } from '../mergeEntry.js';
import { parseResolveToArgPath } from '../plan/resolveTo/arg/index.js';
import { evaluateRunIf } from '../runIf.js';
import { parentWithStitchKeysAsFields } from '../stitchKeyAlias.js';
import type { BackboneExecutionContext, PathSegment, QueryPlanNode } from '../types.js';
import { collectEntitiesAtPath as collectEntitiesAtPathImport } from './entitiesAtPath.js';
import { markNullEntityKeys } from './entityBatch.js';
import {
  pushBatchErrorGroups,
  pushEntityFailure,
  pushEntityRequestFailure,
  type EntityErrorTarget,
} from './entityErrors.js';
import { prepareBatchRequest, readBatchResponse } from './entityLists.js';
import {
  batchedKeyIdentity,
  beginEntityReuseNode,
  entityReuseAllowed,
  registerReuseProducer,
  rememberEntityForReuse,
  tryReuseEntityIntoParent as tryReuseEntityIntoParentImport,
  undoEntityReuseNode,
} from './entityReuse.js';
import { awaitMaybePromises, getSubschemaExecutor } from './executors.js';
import { executeFetchNode } from './fetchNode.js';
import { compileFlattenCollector } from './flattenProgram.js';
import { mergeEntityIntoParent } from './mergeResults.js';
import { executeResolveToBatchFetch } from './resolveTo/batch/index.js';
import { readRuntimeTypename } from './runtimeTypename.js';
import {
  entityResultForParent as entityResultForParentImport,
  trackSharedResults as trackSharedResultsImport,
} from './sharedResults.js';
import { ensureUsedVariableValues, mergeVariableName, pickClientVariables } from './variables.js';

const tryReuseEntityIntoParent = tryReuseEntityIntoParentImport;
const entityResultForParent = entityResultForParentImport;
const trackSharedResults = trackSharedResultsImport;
const collectEntitiesAtPath = collectEntitiesAtPathImport;

type BatchFetchAlias = Extract<QueryPlanNode, { kind: 'BatchFetch' }>['aliases'][number];

export type BatchAliasPrep = EntityErrorTarget & {
  alias: string;
  /** Index into `node.aliases` so null-stamp / merge use the matching alias. */
  aliasIndex: number;
  keyCount: number;
  rememberEntities?: boolean;
};

/** The part of an {@link EntityErrorTarget} that the plan already knows. */
export function entityErrorTargetOf(
  alias: BatchFetchAlias,
): Omit<EntityErrorTarget, 'parents' | 'parentKeyIndex' | 'keyOffset'> {
  return {
    entityTypeName: alias.entityTypeName,
    flattenPaths: alias.flattenPaths,
    selectionSet: alias.selectionSet,
    leafKeySelection: alias.leafKeySelection,
    fieldAliasRestore: alias.fieldAliasRestore,
  };
}

export function matchEntityParent(
  parent: Record<string, any>,
  entityTypeName: string,
  schema: GraphQLSchema,
): boolean {
  if (parent == null) {
    return false;
  }
  const parentTypename = readRuntimeTypename(parent);
  if (parentTypename === entityTypeName) {
    return true;
  }
  const entityType = schema.getType(entityTypeName);
  // Union merges (Major @merge): stubs from another subgraph (StubMajor) sit
  // at the flatten path with a member __typename that is not the union name.
  // Accept every parent at the path — path scoping is the Cast. Same rule as
  // standalone Fetch so BatchFetch does not drop StubMajor parents.
  if (isUnionType(entityType)) {
    return true;
  }
  // Typeless parents: only valid for @interfaceObject interface nodes.
  // Concrete Cast (Cat vs Dog) must not claim every typeless list item.
  if (parentTypename == null) {
    return isInterfaceType(entityType);
  }
  if (!isInterfaceType(entityType)) {
    return false;
  }
  const runtime = schema.getType(parentTypename);
  return isObjectType(runtime) && runtime.getInterfaces().some(i => i.name === entityTypeName);
}

/**
 * When an abstract resolveToWrite node runs, detect concretes whose own field
 * `@resolveTo` names a different subgraph source than this node (after stripping
 * `_encapsulated_<sourceName>_`). Also treat a different `sourceName` vs node
 * subschema as a different source.
 */
export function resolveToSourceTypeNameAsOperation(
  sourceTypeName: string | undefined,
  subschema: Subschema,
): OperationTypeNode | undefined {
  if (!sourceTypeName) {
    return undefined;
  }
  if (
    sourceTypeName === 'Query' ||
    sourceTypeName === 'Mutation' ||
    sourceTypeName === 'Subscription'
  ) {
    return sourceTypeName.toLowerCase() as OperationTypeNode;
  }
  const ss = subschema.schema;
  if (ss.getQueryType()?.name === sourceTypeName) {
    return OperationTypeNode.QUERY;
  }
  if (ss.getMutationType()?.name === sourceTypeName) {
    return OperationTypeNode.MUTATION;
  }
  if (ss.getSubscriptionType()?.name === sourceTypeName) {
    return OperationTypeNode.SUBSCRIPTION;
  }
  return undefined;
}

export function clientFieldHasDifferentResolveToSource(
  parent: Record<string, any>,
  declaringType: GraphQLInterfaceType,
  schema: GraphQLSchema,
  nodeRootField: FieldNode,
  clientFieldNode: FieldNode | undefined,
  nodeSubschema: Subschema,
  nodeOperation?: OperationTypeNode,
): boolean {
  const tn = readRuntimeTypename(parent);
  if (tn == null || tn === declaringType.name) {
    return false;
  }
  const concrete = schema.getType(tn);
  if (!isObjectType(concrete)) {
    return false;
  }
  const clientFieldName = clientFieldNode?.name.value ?? nodeRootField.name.value;
  const field = concrete.getFields()[clientFieldName];
  if (!field) {
    return false;
  }
  const dirs = getDirectiveExtensions<{
    resolveTo: {
      sourceName?: string;
      sourceTypeName?: string;
      sourceFieldName?: string;
    };
  }>(field as any);
  const concreteResolveTo = dirs?.resolveTo?.[0];
  const concreteSource = concreteResolveTo?.sourceFieldName;
  if (!concreteResolveTo || !concreteSource) {
    return false;
  }
  if (
    concreteResolveTo.sourceName &&
    nodeSubschema.name &&
    concreteResolveTo.sourceName !== nodeSubschema.name
  ) {
    return true;
  }
  // Query vs Mutation (incl. renamed roots) with the same field name are
  // different sources — match planner identity via sourceTypeName / operation.
  if (nodeOperation) {
    const concreteOp = resolveToSourceTypeNameAsOperation(
      concreteResolveTo.sourceTypeName,
      nodeSubschema,
    );
    if (concreteOp != null && concreteOp !== nodeOperation) {
      return true;
    }
  }
  const encPrefix = `_encapsulated_${concreteResolveTo.sourceName ?? ''}_`;
  const normalizedConcreteSource = concreteSource.startsWith(encPrefix)
    ? concreteSource.slice(encPrefix.length)
    : concreteSource;
  return normalizedConcreteSource !== nodeRootField.name.value;
}

export function collectAliasParents(
  ctx: BackboneExecutionContext,
  entityTypeName: string,
  flattenPaths: PathSegment[][],
): Array<Record<string, any>> {
  const parents: Array<Record<string, any>> = [];
  const seen = new Set<Record<string, any>>();
  // Lean wire: one compiled Router-style walk across all flatten paths.
  if (ctx.leanWire === true && flattenPaths.length) {
    const located: Array<Record<string, any>> = [];
    compileFlattenCollector(flattenPaths).collect(ctx.data, located);
    for (const p of located) {
      if (matchEntityParent(p, entityTypeName, ctx.schema) && !seen.has(p)) {
        seen.add(p);
        parents.push(p);
      }
    }
    return parents;
  }
  for (const path of flattenPaths) {
    const located = collectEntitiesAtPath(ctx.data, path);
    for (const p of located) {
      if (matchEntityParent(p, entityTypeName, ctx.schema) && !seen.has(p)) {
        seen.add(p);
        parents.push(p);
      }
    }
  }
  return parents;
}

export function projectRepresentations(
  parents: Array<Record<string, any>>,
  nodeSubschema: Subschema,
  entityTypeName: string,
  preboundEntry?: ReturnType<typeof getBatchedMergeEntry>,
  dependencyRemaps?: Record<string, string>,
): {
  keys: any[];
  parentKeyIndex: number[];
  entry: {
    fieldName: string;
    key: (p: any) => any;
    argsFromKeys: (keys: ReadonlyArray<any>) => Record<string, any>;
  };
} | null {
  const entry = preboundEntry ?? getBatchedMergeEntry(nodeSubschema, entityTypeName);
  if (!entry) {
    return null;
  }
  const keys: any[] = [];
  const identityToIndex = new Map<string, number>();
  const parentKeyIndex: number[] = new Array(parents.length);
  for (let i = 0; i < parents.length; i++) {
    const key = entry.key(parentWithStitchKeysAsFields(parents[i]!, dependencyRemaps));
    if (key == null) {
      parentKeyIndex[i] = -1;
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
  return {
    keys,
    parentKeyIndex,
    entry: {
      fieldName: entry.fieldName,
      key: entry.key,
      argsFromKeys: entry.argsFromKeys,
    },
  };
}

/**
 * Bind client vars from ctx onto merge-arg variables from argsFromKeys.
 * When the document uses a collision-free `mergeVariableName`, remap the
 * single argsFromKeys key onto that name before binding client variables so a
 * colliding client name cannot overwrite the merge keys.
 */
export function bindMergeNodeVariables(
  mergeArgs: Record<string, any>,
  clientVariableNames: readonly string[] | undefined,
  ctx: BackboneExecutionContext,
  mergeVariableName?: string,
): Record<string, any> {
  let variables: Record<string, any> = Object.assign(Object.create(null), mergeArgs);
  if (mergeVariableName) {
    const keys = Object.keys(mergeArgs);
    if (keys.length === 1 && keys[0] !== mergeVariableName) {
      variables = Object.create(null);
      variables[mergeVariableName] = mergeArgs[keys[0]!];
    }
  }
  if (!clientVariableNames?.length) {
    return variables;
  }
  ensureUsedVariableValues(clientVariableNames, ctx.variableValues, ctx.variableCoercers);
  const clientVars = pickClientVariables(clientVariableNames, ctx);
  if (clientVars != null) {
    Object.assign(variables, clientVars);
  }
  return variables;
}

/**
 * Multi-type BatchFetch - one prebuilt merge-field document with inline
 * fragments for every alias, one subgraph HTTP round-trip, then slice the
 * result array by key ranges. Nested alias selections fall back to parallel
 * Fetches (gateway `batch` executor still collapses same-tick merge fields).
 */

export function isPlainOrNullProtoObject(value: unknown): value is Record<string, any> {
  if (value == null || typeof value !== 'object') {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  // Accept `{}` and `Object.create(null)` intermediates so nested sibling
  // writes (`filter.country` then `filter.language`) keep prior keys.
  return proto === Object.prototype || proto === null;
}

/** dset parity: integer-string segments create / keep array intermediates. */
export function isIntegerPathSegment(seg: string): boolean {
  return /^(?:0|[1-9]\d*)$/.test(seg);
}

export function deepSetPath(obj: Record<string, any>, path: string, value: any): void {
  const parts = parseResolveToArgPath(path) ?? path.split('.');
  // Inline dangerous-key checks at every write so CodeQL js/prototype-pollution-utility
  // sees the guard (helper-only early returns are often missed by the query).
  let cur: any = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i]!;
    if (isDangerousObjectKey(seg)) {
      return;
    }
    const nextSeg = parts[i + 1]!;
    const next = cur[seg];
    // Integer next → prefer array (dset list parity), but keep an existing
    // plain object so mixed named+integer destinations (`payload.01` then
    // `payload.0`) do not drop earlier keys. Named next → plain object; if an
    // array is already there, promote indices into an object so named keys
    // survive JSON serialization.
    if (isIntegerPathSegment(nextSeg)) {
      if (Array.isArray(next) || isPlainOrNullProtoObject(next)) {
        // keep
      } else {
        cur[seg] = [];
      }
    } else if (isPlainOrNullProtoObject(next)) {
      // keep
    } else if (Array.isArray(next)) {
      const promoted: Record<string, any> = Object.create(null);
      for (let j = 0; j < next.length; j++) {
        if (Object.prototype.hasOwnProperty.call(next, j) && next[j] !== undefined) {
          promoted[String(j)] = next[j];
        }
      }
      cur[seg] = promoted;
    } else {
      cur[seg] = Object.create(null);
    }
    cur = cur[seg];
  }
  const last = parts[parts.length - 1]!;
  if (isDangerousObjectKey(last)) {
    return;
  }
  cur[last] = value;
}

export function executeBatchFetchNode(
  node: Extract<QueryPlanNode, { kind: 'BatchFetch' }>,
  ctx: BackboneExecutionContext,
): MaybePromise<void> {
  if (node.resolveToBatch) {
    if (!evaluateRunIf(node.runIf, ctx.variableValues, ctx.variableCoercers)) {
      return;
    }
    return executeResolveToBatchFetch(node, ctx);
  }
  if (!node.aliases.length) {
    return;
  }
  const activeAliases = node.aliases.filter(a =>
    evaluateRunIf(a.runIf ?? node.runIf, ctx.variableValues, ctx.variableCoercers),
  );
  if (!activeAliases.length) {
    return;
  }

  // Prefer one concatenated merge-field HTTP when the plan attached a document
  // and the raw path is safe:
  // - leaf-only aliases (scalars / @include/@skip), or
  // - mixed entity types (optimizations: User.reviews + Product.reviews → one
  //   node; each `_entities` result matches one type inline fragment).
  // Same-type nested multi-alias BatchFetch stays on parallel Fetch: the
  // prebuilt doc unions same-type inline fragments for every key, which
  // mis-merges deep many-plans trees (n1.n0.n4.n5.f6). Gateway `batch`
  // still collapses same-tick Fetches.
  const allLeafOnly = activeAliases.every(a => a.leafOnly === true);
  const mixedEntityTypes = activeAliases.some(
    a => a.entityTypeName !== activeAliases[0]!.entityTypeName,
  );
  // Raw document unions every alias's selection; runIf only filters which
  // aliases contribute keys. Partial activity must use parallel Fetch so an
  // inactive same-type alias is not selected (and cannot append errors),
  // unless the document has the conditions too.
  if (
    node.document &&
    (activeAliases.length === node.aliases.length || node.documentHasRunIf) &&
    (allLeafOnly || mixedEntityTypes) &&
    activeAliases.every(alias => alias.dependencyRemapsByScope == null)
  ) {
    const prepared: BatchAliasPrep[] = [];
    const allKeys: any[] = [];
    const begunTypes: string[] = [];
    let canRawBatch = true;
    let mergeEntry: ReturnType<typeof getBatchedMergeEntry> = null;

    for (let i = 0; i < activeAliases.length; i++) {
      const a = activeAliases[i]!;
      let parents = collectAliasParents(ctx, a.entityTypeName, a.flattenPaths);
      let rememberEntities = true;
      if (entityReuseAllowed(ctx) && parents.length) {
        const phase = beginEntityReuseNode(ctx, node.subschema, a.entityTypeName);
        begunTypes.push(a.entityTypeName);
        rememberEntities = phase.remember;
        if (phase.tryReuse || (node.reuseFrom?.length ?? 0) > 0) {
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
        }
      } else if (parents.length && (node.reuseFrom?.length ?? 0) > 0) {
        // Hash reuse off but plan-stamped sources still apply.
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
      }
      const aliasIndex = node.aliases.findIndex(alias => alias.alias === a.alias);
      if (!parents.length) {
        prepared.push({
          ...entityErrorTargetOf(a),
          alias: a.alias,
          aliasIndex: aliasIndex < 0 ? i : aliasIndex,
          parents: [],
          parentKeyIndex: [],
          keyOffset: allKeys.length,
          keyCount: 0,
          rememberEntities,
        });
        continue;
      }
      const projected = projectRepresentations(
        parents,
        node.subschema,
        a.entityTypeName,
        undefined,
        a.dependencyRemaps,
      );
      if (!projected) {
        canRawBatch = false;
        break;
      }
      const nextEntry = getBatchedMergeEntry(node.subschema, a.entityTypeName);
      if (!nextEntry) {
        canRawBatch = false;
        break;
      }
      // Raw BatchFetch applies one valuesFromResults to the combined payload.
      // Mixed callbacks across aliases would reorder/reshape the wrong slice.
      if (mergeEntry != null && mergeEntry.valuesFromResults !== nextEntry.valuesFromResults) {
        canRawBatch = false;
        break;
      }
      mergeEntry = nextEntry;
      const keyOffset = allKeys.length;
      for (const key of projected.keys) {
        allKeys.push(key);
      }
      prepared.push({
        ...entityErrorTargetOf(a),
        alias: a.alias,
        aliasIndex: aliasIndex < 0 ? i : aliasIndex,
        parents,
        parentKeyIndex: projected.parentKeyIndex,
        keyOffset,
        keyCount: projected.keys.length,
        rememberEntities,
      });
    }

    if (canRawBatch && mergeEntry) {
      if (!allKeys.length) {
        return;
      }
      const fieldName = mergeEntry.fieldName;
      const batch = prepareBatchRequest(node, mergeEntry, allKeys, prepared);
      const variables = bindMergeNodeVariables(
        batch.mergeArgs,
        batch.variableNames,
        ctx,
        batch.mergeVariableName,
      );
      const executor = getSubschemaExecutor(node.subschema, ctx.contextValue);
      return handleMaybePromise(
        () =>
          executor({
            document: batch.document,
            variables,
            context: ctx.contextValue,
            rootValue: node.subschema.rootValue ?? ctx.rootValue,
            operationType: OperationTypeNode.QUERY,
            signal: ctx.signal,
            subgraphName: node.subschema.name,
            // Entity-merge hop: skip upload scan when no client vars are bound.
            noFiles: !batch.variableNames?.length,
          } as ExecutionRequest) as MaybePromise<ExecutionResult>,
        (result: ExecutionResult) => {
          const { entities, errorGroups, unanswered } = readBatchResponse(
            batch,
            result,
            mergeEntry,
            allKeys,
          );
          const failedKeys = new Set<number>();
          if (errorGroups.length) {
            pushBatchErrorGroups(ctx, errorGroups, prepared, failedKeys);
          }
          for (const prep of prepared) {
            if (!prep.keyCount || unanswered?.has(prep.aliasIndex)) {
              continue;
            }
            const aliasMeta = node.aliases[prep.aliasIndex];
            if (!Array.isArray(entities)) {
              continue;
            }
            const shared =
              aliasMeta?.sharedResultGroups == null
                ? undefined
                : trackSharedResults(aliasMeta, ctx.data, prep.parents.length, prep.keyCount);
            for (let i = 0; i < prep.parents.length; i++) {
              const ki = prep.parentKeyIndex[i]!;
              if (ki < 0) {
                continue;
              }
              const entity = entities[prep.keyOffset + ki];
              if (entity instanceof Error) {
                pushEntityFailure(ctx, entity, prep, i);
                continue;
              }
              const aliasMeta = node.aliases[prep.aliasIndex];
              if (entity == null || typeof entity !== 'object') {
                if (failedKeys.has(prep.keyOffset + ki)) {
                  continue;
                }
                markNullEntityKeys(
                  prep.parents[i]!,
                  node.subschema,
                  prep.entityTypeName,
                  getStitchingInfo(ctx.schema),
                  undefined,
                  aliasMeta?.nullEntityLeafNames,
                  aliasMeta?.allMergeKeyNames,
                );
                continue;
              }
              restoreMergeFieldAliases(entity, aliasMeta?.fieldAliasRestore);
              mergeEntityIntoParent(
                prep.parents[i]!,
                shared === undefined
                  ? (entity as Record<string, any>)
                  : entityResultForParent(entity, shared, ki, prep.parents[i]!),
                ctx.schema,
                node.subschema,
                ctx,
                aliasMeta?.stitchKeyInjects,
                aliasMeta?.stitchTypenameInjects,
              );
              if (prep.rememberEntities !== false) {
                rememberEntityForReuse(ctx, node.subschema, prep.entityTypeName, prep.parents[i]!);
              }
            }
            registerReuseProducer(ctx, node.id, prep.parents);
          }
        },
        err => pushEntityRequestFailure(ctx, err, prepared),
      );
    }
    for (const typeName of begunTypes) {
      undoEntityReuseNode(ctx, node.subschema, typeName);
    }
  }

  // Nested / abstract aliases: parallel Fetch (gateway batch executor merges
  // same-tick merge fields when `batch` is enabled).
  const jobs = activeAliases.map(a =>
    executeFetchNode(
      {
        kind: 'Fetch',
        subschema: node.subschema,
        entityTypeName: a.entityTypeName,
        selectionSet: a.selectionSet,
        flattenPaths: a.flattenPaths,
        runIf: a.runIf,
        leafOnly: a.leafOnly,
        leafKeySelection: a.leafKeySelection,
        reuseSelection: a.reuseSelection,
        sharedResultGroups: a.sharedResultGroups,
        dependencyRemaps: a.dependencyRemaps,
        dependencyRemapsByScope: a.dependencyRemapsByScope,
        stitchKeyInjects: a.stitchKeyInjects,
        stitchTypenameInjects: a.stitchTypenameInjects,
        nullEntityLeafNames: a.nullEntityLeafNames,
        mergeKeyNames: a.mergeKeyNames,
        allMergeKeyNames: a.allMergeKeyNames,
        contextArguments: a.contextArguments,
      },
      ctx,
    ),
  );
  return awaitMaybePromises(jobs);
}
