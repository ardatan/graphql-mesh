import { GraphQLError, Kind, OperationTypeNode } from 'graphql';
import type { SelectionNode, SelectionSetNode } from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import { relocatedError } from '@graphql-tools/utils';
import type { ExecutionRequest, ExecutionResult } from '@graphql-tools/utils';
import { handleMaybePromise } from '@whatwg-node/promise-helpers';
import type { MaybePromise } from '@whatwg-node/promise-helpers';
import { getStitchingInfo as getStitchingInfoImport } from '../../getStitchingInfo.js';
import {
  getBatchedMergeEntry as getBatchedMergeEntryImport,
  mergeArgsFromKeys as mergeArgsFromKeysImport,
} from '../mergeEntry.js';
import { parentWithStitchKeysAsFields as parentWithStitchKeysAsFieldsImport } from '../stitchKeyAlias.js';
import type { BackboneExecutionContext, StitchPlanNode } from '../types.js';
import {
  bindMergeHopVariables as bindMergeHopVariablesImport,
  isLeafOnlySelection as isLeafOnlySelectionImport,
} from './batchFetchNode.js';
import type { ParentWithGatewayPath } from './entitiesAtPath.js';
import {
  batchedKeyIdentity as batchedKeyIdentityImport,
  rememberEntityForReuse as rememberEntityForReuseImport,
} from './entityReuse.js';
import {
  emitSatisfiabilityIfUnresolvable as emitSatisfiabilityIfUnresolvableImport,
  pushMergeFailureErrors as pushMergeFailureErrorsImport,
} from './errors.js';
import { getSubschemaExecutor as getSubschemaExecutorImport } from './executors.js';
import {
  classifyParentMergeKeys as classifyParentMergeKeysImport,
  mergeKeyFieldNames as mergeKeyFieldNamesImport,
} from './mergeKeys.js';
import { mergeEntityIntoParent as mergeEntityIntoParentImport } from './mergeResults.js';
import { mergeVariableName as mergeVariableNameImport } from './variables.js';

// Capture live ESM bindings once (vitest export-getter tax / Router #1860).
const getStitchingInfo = getStitchingInfoImport;
const getBatchedMergeEntry = getBatchedMergeEntryImport;
const mergeArgsFromKeys = mergeArgsFromKeysImport;
const parentWithStitchKeysAsFields = parentWithStitchKeysAsFieldsImport;
const bindMergeHopVariables = bindMergeHopVariablesImport;
const isLeafOnlySelection = isLeafOnlySelectionImport;
const batchedKeyIdentity = batchedKeyIdentityImport;
const rememberEntityForReuse = rememberEntityForReuseImport;
const emitSatisfiabilityIfUnresolvable = emitSatisfiabilityIfUnresolvableImport;
const pushMergeFailureErrors = pushMergeFailureErrorsImport;
const getSubschemaExecutor = getSubschemaExecutorImport;
const classifyParentMergeKeys = classifyParentMergeKeysImport;
const mergeKeyFieldNames = mergeKeyFieldNamesImport;
const mergeEntityIntoParent = mergeEntityIntoParentImport;
const mergeVariableName = mergeVariableNameImport;

export { mergeKeyFieldNames, parentHasMergeKeys, parentHasNullMergeKey } from './mergeKeys.js';

/**
 * When an entity hop resolves to null, stamp merge-key / leaf fields from that
 * hop as `null` on the parent so later hops see explicit null-keys (not "never
 * fetched") and skip without SATISFIABILITY_ERROR.
 */
export function markNullEntityKeys(
  parent: Record<string, any>,
  hopSubschema: Subschema,
  entityTypeName: string,
  stitchingInfo: StitchingInfo | undefined,
  hopSelectionSet?: SelectionSetNode,
): void {
  const names = new Set<string>();
  const info = stitchingInfo?.mergedTypes[entityTypeName];
  if (info) {
    for (const name of mergeKeyFieldNames(info.selectionSets.get(hopSubschema))) {
      names.add(name);
    }
    for (const ss of info.selectionSets.values()) {
      for (const name of mergeKeyFieldNames(ss)) {
        names.add(name);
      }
    }
  }
  const collectLeaves = (selections: readonly SelectionNode[]) => {
    for (const sel of selections) {
      if (sel.kind === Kind.FIELD) {
        if (sel.name.value !== '__typename' && !sel.selectionSet) {
          names.add(sel.name.value);
        }
      } else if (sel.kind === Kind.INLINE_FRAGMENT) {
        collectLeaves(sel.selectionSet.selections);
      }
    }
  };
  if (hopSelectionSet) {
    collectLeaves(hopSelectionSet.selections);
  }
  for (const name of names) {
    if (!(name in parent)) {
      parent[name] = null;
    }
  }
}

export function normalizeExecutorRejection(err: unknown): Error {
  if (err instanceof Error) {
    return err;
  }
  return new GraphQLError(err == null ? 'Contextual subgraph request failed' : String(err));
}

/**
 * Batched type-merge hop: project keys once, one merge-field call for all
 * parents, index-merge. Uses MergedTypeConfig (`fieldName`/`argsFromKeys`) -
 * federation `_entities` or plain stitching `usersByIds` alike.
 */
export function tryExecuteEntitiesBatch(
  node: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  parentsWithPaths: ParentWithGatewayPath[],
  hopSubschema: Subschema,
  ctx: BackboneExecutionContext,
  /** When false, skip remember — a later hop will not read this snapshot. */
  rememberEntities = true,
): MaybePromise<void> | undefined {
  const typeName = node.entityTypeName!;
  const entry = getBatchedMergeEntry(hopSubschema, typeName);
  if (!entry) {
    return undefined;
  }

  // Raw-batch eligibility before missing-key preflight so the classic path
  // reports its own errors when this Fetch is ineligible for raw batch.
  // Nested selections stay on the classic/grouped resolver path: a raw
  // `_entities` round-trip with deep selections can move more merge work onto
  // the gateway than N memoized classic resolves on this fixture.
  if (!(node.document && isLeafOnlySelection(node.selectionSet))) {
    return undefined;
  }

  const parents = parentsWithPaths.map(pp => pp.parent);
  const parentGatewayPaths = parentsWithPaths.map(pp => pp.gatewayPath);

  const stitchingInfo = getStitchingInfo(ctx.schema);
  const mergedTypeInfo = stitchingInfo?.mergedTypes[typeName];
  // Hoist once per hop — was recomputed for every parent.
  const keyFields = mergedTypeInfo
    ? mergeKeyFieldNames(mergedTypeInfo.selectionSets.get(hopSubschema))
    : [];
  const keyFn = entry.key;
  const keys: any[] = [];
  const identityToIndex = new Map<string, number>();
  const parentKeyIndex: number[] = new Array(parents.length);
  let anyUnsatisfiable = false;
  for (let i = 0; i < parents.length; i++) {
    if (keyFields.length) {
      const keyState = classifyParentMergeKeys(parents[i]!, keyFields);
      // Explicit null-keys (prior hop returned null entity): skip silently.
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
            hopSubschema,
            typeName,
            node.selectionSet,
            parentGatewayPaths[i] ?? node.flattenPaths?.[0] ?? [],
            mergedTypeInfo,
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
        for (let i = 0; i < parents.length; i++) {
          if (parentKeyIndex[i]! < 0) {
            continue;
          }
          const parentTypeName = parents[i]?.__typename;
          pushMergeFailureErrors(
            ctx,
            results,
            parentGatewayPaths[i] ?? [],
            node.selectionSet,
            typeof parentTypeName === 'string' ? parentTypeName : undefined,
          );
        }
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
        // Error array from things(ids): stamp onto each leaf at this parent's
        // concrete gateway path (['books', 1, 'title']) - not flattenPaths[0].
        const parentTypeName = parents[i]?.__typename;
        pushMergeFailureErrors(
          ctx,
          entity,
          parentGatewayPaths[i] ?? [],
          node.selectionSet,
          typeof parentTypeName === 'string' ? parentTypeName : undefined,
        );
        continue;
      }
      if (entity == null || typeof entity !== 'object') {
        if (keyIndicesWithLeafErrors.has(ki)) {
          continue;
        }
        markNullEntityKeys(
          parents[i]!,
          hopSubschema,
          typeName,
          getStitchingInfo(ctx.schema),
          node.selectionSet,
        );
        continue;
      }
      mergeEntityIntoParent(
        parents[i]!,
        entity as Record<string, any>,
        ctx.schema,
        node.subschema,
        ctx,
        node.selectionSet,
      );
      if (rememberEntities) {
        rememberEntityForReuse(ctx, node.subschema, node.entityTypeName!, parents[i]!);
      }
    }
  };

  const args = bindMergeHopVariables(
    mergeArgsFromKeys(entry, keys, hopSubschema.schema),
    node.variableNames,
    ctx,
    node.mergeVariableName,
  );
  const executor = getSubschemaExecutor(hopSubschema, ctx.contextValue);
  return handleMaybePromise(
    () =>
      executor({
        document: node.document!,
        variables: args,
        context: ctx.contextValue,
        rootValue: hopSubschema.rootValue ?? ctx.rootValue,
        operationType: OperationTypeNode.QUERY,
        signal: ctx.signal,
        subgraphName: hopSubschema.name,
      } satisfies ExecutionRequest) as MaybePromise<ExecutionResult>,
    (result: ExecutionResult) => {
      if (result.errors?.length) {
        // Remap batch merge-field paths (`_entities.1.title`) onto every parent
        // whose key index matches, using that parent's concrete gateway path
        // (list indices included) — not flattenPaths[0] alone.
        const mergeField = entry.fieldName;
        for (const error of result.errors as GraphQLError[]) {
          const path = error.path;
          if (path?.length && path[0] === mergeField && typeof path[1] === 'number') {
            const keyIdx = path[1] as number;
            let remapped = false;
            for (let i = 0; i < parents.length; i++) {
              if (parentKeyIndex[i] !== keyIdx) {
                continue;
              }
              const gatewayPrefix = parentGatewayPaths[i] ?? [mergeField];
              // List-slot error with no field suffix (`manufacturers.0` from a
              // resolver GraphQLError that graphql-js turned into null+errors):
              // stamp onto selected leaves like classic mergeFields / Error
              // array items and contextual batch remapping. Do not relocate
              // onto the entity path alone - that loses message/extensions and
              // lets markNullEntityKeys preset leaves to null.
              if (path.length === 2) {
                const parentTypeName = parents[i]?.__typename;
                pushMergeFailureErrors(
                  ctx,
                  error,
                  gatewayPrefix,
                  node.selectionSet,
                  typeof parentTypeName === 'string' ? parentTypeName : undefined,
                );
                keyIndicesWithLeafErrors.add(keyIdx);
              } else {
                ctx.errors.push(relocatedError(error, [...gatewayPrefix, ...path.slice(2)]));
              }
              remapped = true;
            }
            if (!remapped) {
              ctx.errors.push(error);
            }
          } else if (path?.length === 1 && path[0] === mergeField) {
            // Whole-entity throw (userById failure): relocate onto each
            // requested leaf for every active parent, not the entity root.
            for (let i = 0; i < parents.length; i++) {
              if (parentKeyIndex[i]! < 0) {
                continue;
              }
              const parentTypeName = parents[i]?.__typename;
              pushMergeFailureErrors(
                ctx,
                error,
                parentGatewayPaths[i] ?? [mergeField],
                node.selectionSet,
                typeof parentTypeName === 'string' ? parentTypeName : undefined,
              );
            }
          } else {
            ctx.errors.push(error);
          }
        }
      }
      let payload = result.data?.[entry.fieldName];
      // Errors-only responses leave payload undefined; do not call unwrap
      // callbacks that assume an array (mergeResults already no-ops on absent).
      if (entry.valuesFromResults != null && payload != null) {
        payload = entry.valuesFromResults(payload, keys);
      }
      mergeResults(payload);
    },
  );
}
