import type { DocumentNode, GraphQLError } from 'graphql';
import { relocatedError, type ExecutionResult } from '@graphql-tools/utils';
import { pickEntityListDocument } from '../entityListDocument.js';
import { getBatchedMergeEntry, mergeArgsFromKeys, type BatchedMergeEntry } from '../mergeEntry.js';
import type { BackboneExecutionContext, QueryPlanNode, StitchEntityList } from '../types.js';
import { applyValuesFromResultsOnce } from './valuesFromResults.js';

type BatchNode = Extract<QueryPlanNode, { kind: 'BatchFetch' }>;

/** Keys of one entity list, with their positions among all keys of the batch. */
type EntityListKeys = {
  list: StitchEntityList;
  entry: BatchedMergeEntry;
  keys: any[];
  positions: number[];
};

export type BatchRequest = {
  document: DocumentNode;
  /** Merge field arguments by variable name; client variables are not included. */
  mergeArgs: Record<string, any>;
  /** Client variables that {@link document} declares. */
  variableNames: readonly string[] | undefined;
  mergeVariableName: string | undefined;
  /** Absent when every alias shares one entity list. */
  listKeys?: EntityListKeys[];
};

/**
 * Document and merge arguments for one batch request. `prepared` follows
 * `node.aliases`, and each member's keys start at its `keyOffset`.
 */
export function prepareBatchRequest(
  node: BatchNode,
  mergeEntry: BatchedMergeEntry,
  allKeys: readonly any[],
  prepared: ReadonlyArray<{ keyOffset: number }>,
): BatchRequest {
  const { schema } = node.subschema;
  if (node.entityLists == null) {
    return {
      document: node.document!,
      mergeArgs: mergeArgsFromKeys(mergeEntry, allKeys, schema),
      variableNames: node.variableNames,
      mergeVariableName: node.mergeVariableName,
    };
  }
  const listKeys: EntityListKeys[] = [];
  const mergeArgs: Record<string, any> = Object.create(null);
  for (const list of node.entityLists) {
    const keys: any[] = [];
    const positions: number[] = [];
    let entry = mergeEntry;
    for (const aliasIndex of list.aliasIndices) {
      const start = prepared[aliasIndex]!.keyOffset;
      const end = prepared[aliasIndex + 1]?.keyOffset ?? allKeys.length;
      if (start === end) {
        continue;
      }
      entry =
        getBatchedMergeEntry(node.subschema, node.aliases[aliasIndex]!.entityTypeName) ?? entry;
      for (let position = start; position < end; position++) {
        keys.push(allKeys[position]);
        positions.push(position);
      }
    }
    if (!keys.length) {
      continue;
    }
    mergeArgs[list.variableName] = Object.values(mergeArgsFromKeys(entry, keys, schema))[0];
    listKeys.push({ list, entry, keys, positions });
  }
  const { document, variableNames } =
    listKeys.length === node.entityLists.length
      ? { document: node.document!, variableNames: node.variableNames }
      : pickEntityListDocument(
          node.document!,
          listKeys.map(({ list }) => list),
        );
  return { document, mergeArgs, variableNames, mergeVariableName: undefined, listKeys };
}

export type BatchErrorGroup = {
  /** Errors with paths that start at the merge field, not at a list alias. */
  errors: readonly GraphQLError[];
  /** Members the errors can belong to; absent when they can belong to any. */
  aliasIndices?: readonly number[];
  rawToKeyIndices: Map<number, number[]> | null;
};

export type BatchResponse = {
  /** Entities in the order of the batch keys. */
  entities: any;
  errorGroups: BatchErrorGroup[];
  /** Members whose entity list came back without a result. */
  unanswered?: ReadonlySet<number>;
};

function listedAliasCount(listKeys: readonly EntityListKeys[]): number {
  return listKeys.reduce((count, { list }) => count + list.aliasIndices.length, 0);
}

/** Read a batch response into one entity array in the order of `allKeys`. */
export function readBatchResponse(
  request: BatchRequest,
  result: ExecutionResult,
  mergeEntry: BatchedMergeEntry,
  allKeys: readonly any[],
): BatchResponse {
  const errors = (result.errors ?? []) as readonly GraphQLError[];
  const hasErrors = errors.length > 0;
  const { fieldName } = mergeEntry;
  if (request.listKeys == null) {
    const { entities, rawToKeyIndices } = applyValuesFromResultsOnce(
      mergeEntry.valuesFromResults,
      result.data?.[fieldName],
      allKeys,
      hasErrors,
    );
    return { entities, errorGroups: hasErrors ? [{ errors, rawToKeyIndices }] : [] };
  }

  const entities: any[] = new Array(allKeys.length);
  const unanswered = new Set<number>();
  const errorGroups: BatchErrorGroup[] = [];
  const located = new Set<GraphQLError>();
  for (const { list, entry, keys, positions } of request.listKeys) {
    // Each list has its own callback run: a callback that looks rows up by key
    // would return the first row when two lists ask for the same entity.
    const applied = applyValuesFromResultsOnce(
      entry.valuesFromResults,
      result.data?.[list.responseKey],
      keys,
      hasErrors,
    );
    if (Array.isArray(applied.entities)) {
      positions.forEach((position, i) => {
        entities[position] = applied.entities[i];
      });
    } else {
      for (const aliasIndex of list.aliasIndices) {
        unanswered.add(aliasIndex);
      }
    }
    const listErrors = errors.filter(error => error.path?.[0] === list.responseKey);
    if (!listErrors.length) {
      continue;
    }
    for (const error of listErrors) {
      located.add(error);
    }
    const rawToKeyIndices = new Map<number, number[]>();
    if (applied.rawToKeyIndices == null) {
      positions.forEach((position, i) => rawToKeyIndices.set(i, [position]));
    } else {
      for (const [raw, indices] of applied.rawToKeyIndices) {
        rawToKeyIndices.set(
          raw,
          indices.map(i => positions[i]!),
        );
      }
    }
    errorGroups.push({
      errors: listErrors.map(error => relocatedError(error, [fieldName, ...error.path!.slice(1)])),
      aliasIndices: list.aliasIndices,
      rawToKeyIndices,
    });
  }
  const rest = errors.filter(error => !located.has(error));
  if (rest.length) {
    errorGroups.push({ errors: rest, rawToKeyIndices: null });
  }
  const answered = unanswered.size < listedAliasCount(request.listKeys);
  return { entities: answered ? entities : undefined, errorGroups, unanswered };
}
