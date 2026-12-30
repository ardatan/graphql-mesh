import { OperationTypeNode } from 'graphql';
import type { SelectionSetNode } from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { type ExecutionRequest, type ExecutionResult } from '@graphql-tools/utils';
import { handleMaybePromise } from '@whatwg-node/promise-helpers';
import type { MaybePromise } from '@whatwg-node/promise-helpers';
import { getStitchingInfo } from '../../getStitchingInfo.js';
import {
  getBatchedMergeEntry,
  restoreMergeFieldAliases,
  type BatchedMergeEntry,
} from '../mergeEntry.js';
import type { BackboneExecutionContext, QueryPlanNode } from '../types.js';
import { BatchErrors } from './batchErrors.js';
import {
  bindMergeNodeVariables,
  collectAliasParents,
  executeBatchFetchNode,
  projectRepresentations,
} from './batchFetchNode.js';
import { markNullEntityKeys } from './entityBatch.js';
import { prepareBatchRequest, readBatchResponse } from './entityLists.js';
import {
  beginEntityReuseNode,
  entityReuseAllowed,
  registerReuseProducer,
  rememberEntityForReuse,
  tryReuseEntityIntoParent as tryReuseEntityIntoParentImport,
  undoEntityReuseNode,
} from './entityReuse.js';
import { errorFromFetchThrow } from './errors.js';
import { getSubschemaExecutor } from './executors.js';
import { mergeEntityIntoParent } from './mergeResults.js';
import {
  entityResultForParent as entityResultForParentImport,
  trackSharedResults as trackSharedResultsImport,
} from './sharedResults.js';

const tryReuseEntityIntoParent = tryReuseEntityIntoParentImport;
const entityResultForParent = entityResultForParentImport;
const trackSharedResults = trackSharedResultsImport;

type BatchNode = Extract<QueryPlanNode, { kind: 'BatchFetch' }>;

export type CompiledBatchFetch = {
  node: BatchNode;
  entries: BatchedMergeEntry[];
  selections: SelectionSetNode[];
  fieldName: string;
};

/**
 * Prebind merge entries + executor for a BatchFetch that always takes the raw
 * concatenated document path (no runIf / resolveToBatch / same-type nested).
 */
export function tryCompileBatchFetch(node: BatchNode): CompiledBatchFetch | null {
  if (node.resolveToBatch || node.runIf != null || node.document == null || !node.aliases.length) {
    return null;
  }
  for (const alias of node.aliases) {
    if (alias.runIf != null || alias.contextArguments?.length || alias.dependencyRemapsByScope) {
      return null;
    }
  }
  const allLeafOnly = node.aliases.every(a => a.leafOnly === true);
  const mixedEntityTypes = node.aliases.some(
    a => a.entityTypeName !== node.aliases[0]!.entityTypeName,
  );
  if (!allLeafOnly && !mixedEntityTypes) {
    return null;
  }
  const entries: BatchedMergeEntry[] = [];
  const selections: SelectionSetNode[] = [];
  for (const alias of node.aliases) {
    const entry = getBatchedMergeEntry(node.subschema, alias.entityTypeName);
    if (entry == null) {
      return null;
    }
    if (entries.length && entries[0]!.valuesFromResults !== entry.valuesFromResults) {
      return null;
    }
    entries.push(entry);
    selections.push(alias.selectionSet);
  }
  return {
    node,
    entries,
    selections,
    fieldName: entries[0]!.fieldName,
  };
}

/**
 * Flat-execution BatchFetch: skip runIf/leaf/mixed checks and merge-entry lookup.
 * Same merge semantics as {@link executeBatchFetchNode}'s raw document path.
 */
export function executeCompiledBatchFetch(
  compiled: CompiledBatchFetch,
  ctx: BackboneExecutionContext,
): MaybePromise<void> {
  const { node, entries, fieldName } = compiled;
  const executor = getSubschemaExecutor(node.subschema, ctx.contextValue);
  const prepared: Array<{
    aliasIndex: number;
    entityTypeName: string;
    parents: Array<Record<string, any>>;
    parentKeyIndex: number[];
    keyOffset: number;
    keyCount: number;
    rememberEntities: boolean;
  }> = [];
  const allKeys: any[] = [];
  const begunTypes: string[] = [];
  const nodeSubschema = node.subschema;

  for (let i = 0; i < node.aliases.length; i++) {
    const a = node.aliases[i]!;
    const entry = entries[i]!;
    let parents = collectAliasParents(ctx, a.entityTypeName, a.flattenPaths);
    let rememberEntities = true;
    if (entityReuseAllowed(ctx) && parents.length) {
      const phase = beginEntityReuseNode(ctx, nodeSubschema, a.entityTypeName);
      begunTypes.push(a.entityTypeName);
      rememberEntities = phase.remember;
      if (phase.tryReuse || (node.reuseFrom?.length ?? 0) > 0) {
        parents = parents.filter(
          p =>
            !tryReuseEntityIntoParent(
              ctx,
              nodeSubschema,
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
      parents = parents.filter(
        p =>
          !tryReuseEntityIntoParent(
            ctx,
            nodeSubschema,
            a.entityTypeName,
            p,
            a.selectionSet,
            undefined,
            a.reuseSelection,
            node.reuseFrom,
          ),
      );
    }
    if (!parents.length) {
      prepared.push({
        aliasIndex: i,
        entityTypeName: a.entityTypeName,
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
      nodeSubschema,
      a.entityTypeName,
      entry,
      a.dependencyRemaps,
    );
    if (!projected) {
      for (const typeName of begunTypes) {
        undoEntityReuseNode(ctx, nodeSubschema, typeName);
      }
      // Unexpected: compile assumed a merge entry exists. Fall back to interpreter.
      return executeBatchFetchNode(node, ctx);
    }
    const keyOffset = allKeys.length;
    for (const key of projected.keys) {
      allKeys.push(key);
    }
    prepared.push({
      aliasIndex: i,
      entityTypeName: a.entityTypeName,
      parents,
      parentKeyIndex: projected.parentKeyIndex,
      keyOffset,
      keyCount: projected.keys.length,
      rememberEntities,
    });
  }

  if (!allKeys.length) {
    return;
  }

  // Match dataflow: use the merge entry from the last alias that still had
  // parents/keys — not entries[0], which may be an empty alias whose
  // argsFromKeys would mis-prefix remaining keys.
  let mergeEntry = entries[0]!;
  for (let i = prepared.length - 1; i >= 0; i--) {
    if (prepared[i]!.keyCount > 0) {
      mergeEntry = entries[prepared[i]!.aliasIndex]!;
      break;
    }
  }
  const batch = prepareBatchRequest(node, mergeEntry, allKeys, prepared);
  const variables = bindMergeNodeVariables(
    batch.mergeArgs,
    batch.variableNames,
    ctx,
    batch.mergeVariableName,
  );

  return handleMaybePromise(
    () =>
      executor({
        document: batch.document,
        variables,
        context: ctx.contextValue,
        rootValue: nodeSubschema.rootValue ?? ctx.rootValue,
        operationType: OperationTypeNode.QUERY,
        signal: ctx.signal,
        subgraphName: nodeSubschema.name,
        noFiles: !batch.variableNames?.length,
      } as ExecutionRequest) as MaybePromise<ExecutionResult>,
    (result: ExecutionResult) => {
      const { entities, errorGroups, unanswered } = readBatchResponse(
        batch,
        result,
        mergeEntry,
        allKeys,
      );
      let batchErrors = errorGroups.length
        ? new BatchErrors(ctx, node.aliases, prepared)
        : undefined;
      for (const group of errorGroups) {
        batchErrors!.add(group);
      }
      if (!Array.isArray(entities)) {
        return;
      }
      const stitchingInfo = getStitchingInfo(ctx.schema);
      for (const prep of prepared) {
        if (!prep.keyCount || unanswered?.has(prep.aliasIndex)) {
          continue;
        }
        const shared =
          node.aliases[prep.aliasIndex]?.sharedResultGroups == null
            ? undefined
            : trackSharedResults(
                node.aliases[prep.aliasIndex],
                ctx.data,
                prep.parents.length,
                prep.keyCount,
              );
        for (let i = 0; i < prep.parents.length; i++) {
          const ki = prep.parentKeyIndex[i]!;
          if (ki < 0) {
            continue;
          }
          const entity = entities[prep.keyOffset + ki];
          if (entity instanceof Error) {
            (batchErrors ??= new BatchErrors(ctx, node.aliases, prepared)).failParent(
              prep,
              prep.parents[i]!,
              entity,
            );
            continue;
          }
          if (entity == null || typeof entity !== 'object') {
            if (batchErrors?.failedKeys.has(prep.keyOffset + ki)) {
              continue;
            }
            markNullEntityKeys(
              prep.parents[i]!,
              nodeSubschema,
              prep.entityTypeName,
              stitchingInfo,
              undefined,
              node.aliases[prep.aliasIndex]?.nullEntityLeafNames,
              node.aliases[prep.aliasIndex]?.allMergeKeyNames,
            );
            continue;
          }
          restoreMergeFieldAliases(entity, node.aliases[prep.aliasIndex]?.fieldAliasRestore);
          mergeEntityIntoParent(
            prep.parents[i]!,
            shared === undefined
              ? (entity as Record<string, any>)
              : entityResultForParent(entity, shared, ki, prep.parents[i]!),
            ctx.schema,
            nodeSubschema,
            ctx,
            node.aliases[prep.aliasIndex]?.stitchKeyInjects,
            node.aliases[prep.aliasIndex]?.stitchTypenameInjects,
          );
          if (prep.rememberEntities) {
            rememberEntityForReuse(ctx, nodeSubschema, prep.entityTypeName, prep.parents[i]!);
          }
        }
        registerReuseProducer(ctx, node.id, prep.parents);
      }
    },
    err => {
      new BatchErrors(ctx, node.aliases, prepared).failAll(
        errorFromFetchThrow(err, nodeSubschema, node.aliases[0]?.alias ?? fieldName),
      );
    },
  );
}

/** Exported for tests — subschema typing helper. */
export type CompiledBatchSubschema = Subschema;
