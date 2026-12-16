import { GraphQLError, type FieldNode, type GraphQLOutputType } from 'graphql';
import { batchFieldPathsFromJsonSelection } from '@graphql-mesh/json-selection';
import { isResolveToDottedResultSelection } from '../../../plan/resolveTo/jsonSelection/index.js';
import type { BackboneExecutionContext, QueryPlanNode } from '../../../types.js';
import { errorFromFetchThrow, errorPathSuffixUnder } from '../../errors.js';
import { isLeafOutputType } from '../../variables.js';
import {
  coerceProjectedResolveToLeaf,
  extractResolveToResult,
  extractResolveToResultFromSelection,
  parseResolveToResultSegments,
  prepareResolveToWriteValue,
} from '../write.js';
import { harvestBatchResolveToErrors } from './errors.js';
import { deepGetPath, peelJsonResultSelectionListEnvelope } from './identity.js';
import type { ResolveToBatchParent } from './types.js';

export type MapResolveToBatchResultsArgs = {
  raw: any;
  node: Extract<QueryPlanNode, { kind: 'BatchFetch' }>;
  ctx: BackboneExecutionContext;
  parentsWithPaths: ResolveToBatchParent[];
  parentIndices: number[];
  parentKeyIndex: number[];
  keys: any[];
  responseKey: string;
  valueKeyField: string | undefined;
  listReturnType: boolean | undefined;
  resultPath: string | undefined;
  resultSelection: string | undefined;
  sourceArgsJsonSelection: string | undefined;
  sourceField: FieldNode;
  fieldArgs: Record<string, any>;
  gatewayFieldType: GraphQLOutputType | undefined;
  assignResolveToField: (parent: Record<string, any>, fieldValue: any) => void;
  writeErrorToGroupParents: (value: unknown) => void;
  maybeAbortIfRootNull: (parent: Record<string, any>, written: any) => void;
};

export function mapResolveToBatchResults({
  raw,
  node,
  ctx,
  parentsWithPaths,
  parentIndices,
  parentKeyIndex,
  keys,
  responseKey,
  valueKeyField,
  listReturnType,
  resultPath,
  resultSelection,
  sourceArgsJsonSelection,
  sourceField,
  fieldArgs,
  gatewayFieldType,
  assignResolveToField,
  writeErrorToGroupParents,
  maybeAbortIfRootNull,
}: MapResolveToBatchResultsArgs): void {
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
      payload = extractResolveToResultFromSelection(raw, resultSelection, selectionResolverData);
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
  // Raw nulls have no valueKeyField; skip them when building buckets and let
  // unique keys still match. Duplicate keys with too few (or too many) keyed
  // rows error below instead of falling back to whole-group positional matching.
  if (valueKeyField) {
    const matchesByKey = new Map<any, any[]>();
    if (keyedMapped) {
      for (const entry of keyedMapped) {
        if (entry.value instanceof Error) {
          const gqlErr = errorFromFetchThrow(entry.value, node.subschema, responseKey, sourceField);
          ctx.errors.push(
            new GraphQLError(gqlErr.message, {
              originalError:
                gqlErr.originalError ?? (entry.value instanceof Error ? entry.value : undefined),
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
    const excessDuplicateKeys = new Set<any>();
    if (multiFieldBatchIdentity && hasDuplicateJoinKeys) {
      for (const [key, count] of keyCounts) {
        if (count <= 1) continue;
        const n = matchesByKey.get(key)?.length ?? 0;
        if (n < count) {
          incompleteDuplicateKeys.add(key);
        } else if (n > count) {
          excessDuplicateKeys.add(key);
        }
      }
    }
    const dupKeyMismatch =
      incompleteDuplicateKeys.size > 0
        ? new GraphQLError(
            `Batch @resolveTo field "${responseKey}" returned too few items for duplicate join keys`,
            { path: [responseKey] },
          )
        : excessDuplicateKeys.size > 0
          ? new GraphQLError(
              `Batch @resolveTo field "${responseKey}" returned too many items for duplicate join keys`,
              { path: [responseKey] },
            )
          : null;
    const mismatchedDupKeys =
      incompleteDuplicateKeys.size || excessDuplicateKeys.size
        ? new Set([...incompleteDuplicateKeys, ...excessDuplicateKeys])
        : null;
    const consumedByKey = new Map<any, number>();
    perKey = keys.map(key => {
      if (dupKeyMismatch && mismatchedDupKeys?.has(key)) {
        return dupKeyMismatch;
      }
      const matches = matchesByKey.get(key);
      const duplicateComposite = multiFieldBatchIdentity && (keyCounts.get(key) ?? 0) > 1;
      if (listReturnType) {
        if (!duplicateComposite) {
          // Classic keyed lists: every match for this join key.
          // A single already-mapped list (resultSelection) must not gain an extra wrap.
          if (matches?.length === 1 && Array.isArray(matches[0])) {
            return matches[0];
          }
          return matches ?? [];
        }
        // One same-key row per composite parent (response order).
        const idx = consumedByKey.get(key) ?? 0;
        consumedByKey.set(key, idx + 1);
        const one = matches?.[idx];
        // Preserve explicit mapped null; missing slots stay empty lists.
        if (one === undefined) {
          return [];
        }
        if (one === null) {
          return null;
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
}
