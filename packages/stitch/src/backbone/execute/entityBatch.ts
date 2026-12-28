import { GraphQLError, OperationTypeNode } from 'graphql';
import type { SelectionSetNode } from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import type { ExecutionRequest, ExecutionResult } from '@graphql-tools/utils';
import { handleMaybePromise } from '@whatwg-node/promise-helpers';
import type { MaybePromise } from '@whatwg-node/promise-helpers';
import { getStitchingInfo as getStitchingInfoImport } from '../../getStitchingInfo.js';
import {
  getBatchedMergeEntry as getBatchedMergeEntryImport,
  mergeArgsFromKeys as mergeArgsFromKeysImport,
} from '../mergeEntry.js';
import { parentWithStitchKeysAsFields as parentWithStitchKeysAsFieldsImport } from '../stitchKeyAlias.js';
import type { BackboneExecutionContext, QueryPlanNode } from '../types.js';
import { bindMergeNodeVariables as bindMergeNodeVariablesImport } from './batchFetchNode.js';
import type { ParentWithGatewayPath } from './entitiesAtPath.js';
import {
  groupGatewayPaths,
  pushEntityErrors,
  pushEntityFailure,
  pushEntityRequestFailure,
  pushFailedInputs,
  type EntityErrorTarget,
} from './entityErrors.js';
import {
  batchedKeyIdentity as batchedKeyIdentityImport,
  rememberEntityForReuse as rememberEntityForReuseImport,
} from './entityReuse.js';
import { emitSatisfiabilityIfUnresolvable as emitSatisfiabilityIfUnresolvableImport } from './errors.js';
import { getSubschemaExecutor as getSubschemaExecutorImport } from './executors.js';
import { classifyParentMergeKeys as classifyParentMergeKeysImport } from './mergeKeys.js';
import { mergeEntityIntoParent as mergeEntityIntoParentImport } from './mergeResults.js';
import { applyValuesFromResultsOnce } from './valuesFromResults.js';
import { mergeVariableName as mergeVariableNameImport } from './variables.js';

// Capture live ESM bindings once (vitest export-getter tax).
const getStitchingInfo = getStitchingInfoImport;
const getBatchedMergeEntry = getBatchedMergeEntryImport;
const mergeArgsFromKeys = mergeArgsFromKeysImport;
const parentWithStitchKeysAsFields = parentWithStitchKeysAsFieldsImport;
const bindMergeNodeVariables = bindMergeNodeVariablesImport;
const batchedKeyIdentity = batchedKeyIdentityImport;
const rememberEntityForReuse = rememberEntityForReuseImport;
const emitSatisfiabilityIfUnresolvable = emitSatisfiabilityIfUnresolvableImport;
const getSubschemaExecutor = getSubschemaExecutorImport;
const classifyParentMergeKeys = classifyParentMergeKeysImport;
const mergeEntityIntoParent = mergeEntityIntoParentImport;
const mergeVariableName = mergeVariableNameImport;

export { parentHasMergeKeys, parentHasNullMergeKey } from './mergeKeys.js';

/**
 * When an entity node resolves to null, stamp merge-key / leaf fields from that
 * node as `null` on the parent so later nodes see explicit null-keys (not "never
 * fetched") and skip without SATISFIABILITY_ERROR.
 */
/** Parents a prior hop marked unavailable (null entity). */
const nullEntityParents = new WeakSet<object>();

export function markNullEntityKeys(
  parent: Record<string, any>,
  nodeSubschema: Subschema,
  entityTypeName: string,
  stitchingInfo: StitchingInfo | undefined,
  nodeSelectionSet?: SelectionSetNode,
  nodeLeafNames?: readonly string[],
  allMergeKeyNames?: readonly string[],
): void {
  const names = new Set<string>();
  if (allMergeKeyNames != null) {
    for (const name of allMergeKeyNames) {
      names.add(name);
    }
  }
  if (nodeLeafNames != null) {
    for (const name of nodeLeafNames) {
      names.add(name);
    }
  }
  for (const name of names) {
    if (!(name in parent)) {
      parent[name] = null;
    }
  }
  // Cheap skip signal for later thin hops: key callbacks that rename null
  // placeholders into other argument fields must not submit the parent.
  nullEntityParents.add(parent);
}

export function isNullEntityParent(parent: Record<string, any>): boolean {
  return nullEntityParents.has(parent);
}

export function normalizeExecutorRejection(err: unknown): Error {
  if (err instanceof Error) {
    return err;
  }
  return new GraphQLError(err == null ? 'Contextual subgraph request failed' : String(err));
}

/**
 * Batched type-merge node: project keys once, one merge-field call for all
 * parents, index-merge. Uses MergedTypeConfig (`fieldName`/`argsFromKeys`) -
 * federation `_entities` or plain stitching `usersByIds` alike.
 */
export function tryExecuteEntitiesBatch(
  node: Extract<QueryPlanNode, { kind: 'Fetch' }>,
  parentsWithPaths: ParentWithGatewayPath[],
  nodeSubschema: Subschema,
  ctx: BackboneExecutionContext,
  /** When false, skip remember — a later node will not read this snapshot. */
  rememberEntities = true,
  /** An early request that a real node repeats: that node reports its failure. */
  prefetch = false,
): MaybePromise<void> | undefined {
  const typeName = node.entityTypeName!;
  const entry = getBatchedMergeEntry(nodeSubschema, typeName);
  if (!entry) {
    return undefined;
  }

  // Raw-batch eligibility before missing-key preflight so the classic path
  // reports its own errors when this Fetch is ineligible for raw batch.
  // Nested selections stay on the classic/grouped resolver path: a raw
  // `_entities` round-trip with deep selections can move more merge work onto
  // the gateway than N memoized classic resolves on this fixture.
  if (!(node.document && node.leafOnly === true)) {
    return undefined;
  }

  const parents = parentsWithPaths.map(pp => pp.parent);

  const stitchingInfo = getStitchingInfo(ctx.schema);
  const mergedTypeInfo = stitchingInfo?.mergedTypes[typeName];
  // Hoist once per node — was recomputed for every parent.
  const keyFields = node.mergeKeyNames;
  const keyFn = entry.key;
  const keys: any[] = [];
  const identityToIndex = new Map<string, number>();
  const parentKeyIndex: number[] = new Array(parents.length);
  let anyUnsatisfiable = false;
  const target: EntityErrorTarget = {
    parents,
    parentKeyIndex,
    keyOffset: 0,
    entityTypeName: typeName,
    flattenPaths: node.flattenPaths ?? [],
    selectionSet: node.selectionSet,
    leafKeySelection: node.leafKeySelection,
    // Type guards admit an object at some of its paths only, so keep the paths
    // that passed them.
    gatewayPaths:
      node.parentTypeGuard?.length || node.ancestorTypeGuards?.length
        ? groupGatewayPaths(parentsWithPaths)
        : undefined,
  };
  for (let i = 0; i < parents.length; i++) {
    if (pushFailedInputs(ctx, target, i, nodeSubschema, keyFields)) {
      parentKeyIndex[i] = -1;
      anyUnsatisfiable = true;
      continue;
    }
    if (keyFields?.length) {
      const keyState = classifyParentMergeKeys(parents[i]!, keyFields);
      // Explicit null-keys (prior node returned null entity): skip silently.
      if (keyState === 'nullKey') {
        parentKeyIndex[i] = -1;
        continue;
      }
      // Missing merge keys → SATISFIABILITY (not a batch with undefined keys).
      if (keyState === 'missing') {
        if (
          mergedTypeInfo &&
          emitSatisfiabilityIfUnresolvable(
            ctx,
            parents[i]!,
            nodeSubschema,
            typeName,
            node.selectionSet,
            parentsWithPaths[i]!.gatewayPath,
            mergedTypeInfo,
            node.leafKeySelection,
            keyFields,
          )
        ) {
          parentKeyIndex[i] = -1;
          anyUnsatisfiable = true;
          continue;
        }
      }
    }
    const key = keyFn(parentWithStitchKeysAsFields(parents[i]!));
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
  if (!keys.length) {
    // All parents unsatisfiable / missing keys: errors already emitted when
    // applicable. Return a no-op (not `undefined`) so the caller does not fall
    // through to per-parent resolveInto and re-hit the same missing keys.
    return anyUnsatisfiable ? Promise.resolve() : undefined;
  }

  // Key indices whose list-slot subgraph errors were expanded onto selected
  // leaves. Skip markNullEntityKeys for those so defaultMergedResolver can
  // still throw the stamped message instead of returning a preset null.
  const keyIndicesWithLeafErrors = new Set<number>();

  const mergeResults = (results: any) => {
    if (!Array.isArray(results)) {
      if (results instanceof Error) {
        pushEntityRequestFailure(ctx, results, [target]);
      }
      return;
    }
    for (let i = 0; i < parents.length; i++) {
      const ki = parentKeyIndex[i]!;
      if (ki < 0) {
        continue;
      }
      const entity = results[ki];
      if (entity instanceof Error) {
        pushEntityFailure(ctx, entity, target, i);
        continue;
      }
      if (entity == null || typeof entity !== 'object') {
        if (keyIndicesWithLeafErrors.has(ki)) {
          continue;
        }
        markNullEntityKeys(
          parents[i]!,
          nodeSubschema,
          typeName,
          getStitchingInfo(ctx.schema),
          node.selectionSet,
          node.nullEntityLeafNames,
          node.allMergeKeyNames,
        );
        continue;
      }
      mergeEntityIntoParent(
        parents[i]!,
        entity as Record<string, any>,
        ctx.schema,
        node.subschema,
        ctx,
        node.stitchKeyInjects,
        node.stitchTypenameInjects,
      );
      if (rememberEntities) {
        rememberEntityForReuse(ctx, node.subschema, node.entityTypeName!, parents[i]!);
      }
    }
  };

  // A promise tells the caller that the request was made: `undefined` would
  // send it again through the older path.
  const failRequest = (report: () => void): Promise<void> => {
    if (!prefetch) {
      report();
    }
    return Promise.resolve();
  };

  const args = bindMergeNodeVariables(
    mergeArgsFromKeys(entry, keys, nodeSubschema.schema),
    node.variableNames,
    ctx,
    node.mergeVariableName,
  );
  const executor = getSubschemaExecutor(nodeSubschema, ctx.contextValue);
  return handleMaybePromise(
    () =>
      executor({
        document: node.document!,
        variables: args,
        context: ctx.contextValue,
        rootValue: nodeSubschema.rootValue ?? ctx.rootValue,
        operationType: OperationTypeNode.QUERY,
        signal: ctx.signal,
        subgraphName: nodeSubschema.name,
        noFiles: !node.variableNames?.length,
      } as ExecutionRequest) as MaybePromise<ExecutionResult>,
    (result: ExecutionResult) => {
      const hasErrors = !!result.errors?.length;
      if (hasErrors && result.data?.[entry.fieldName] == null) {
        return failRequest(() =>
          pushEntityErrors(
            ctx,
            result.errors as GraphQLError[],
            entry.fieldName,
            [target],
            null,
            undefined,
          ),
        );
      }
      const { entities, rawToKeyIndices } = applyValuesFromResultsOnce(
        entry.valuesFromResults,
        result.data?.[entry.fieldName],
        keys,
        hasErrors,
      );
      if (hasErrors) {
        pushEntityErrors(
          ctx,
          result.errors as GraphQLError[],
          entry.fieldName,
          [target],
          rawToKeyIndices,
          entities,
          keyIndicesWithLeafErrors,
        );
      }
      mergeResults(entities);
    },
    err => failRequest(() => pushEntityRequestFailure(ctx, err, [target])),
  );
}
