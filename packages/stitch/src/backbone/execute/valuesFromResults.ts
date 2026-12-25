import { relocatedError, type ExecutionResult } from '@graphql-tools/utils';
import { restoreMergeFieldErrorPath, type MergeFieldAliasRestore } from '../mergeEntry.js';
import type { BackboneExecutionContext } from '../types.js';

/**
 * Invoke `valuesFromResults` once on the real payload and recover raw→key
 * provenance via a per-call WeakMap (no mutation of executor-owned rows).
 * Synthetic probes are never used: field-dependent reorder callbacks can leave
 * probes in order while reordering real rows, and WeakMap memoization keyed by
 * `keys` would cache the probe payload for the real merge.
 */
export function applyValuesFromResultsOnce(
  valuesFromResults: ((results: any, keys?: ReadonlyArray<any>) => any) | undefined,
  entities: any,
  keys: readonly any[],
  /** WeakMap provenance is only needed when remapping subgraph errors. */
  needsProvenance: boolean,
): {
  entities: any;
  /** null = identity (no callback) or happy-path (no error remap). */
  rawToKeyIndices: Map<number, number[]> | null;
} {
  if (valuesFromResults == null) {
    return { entities, rawToKeyIndices: null };
  }
  // Error-only subgraph responses leave the merge field absent/null: skip the
  // callback so list mappers cannot throw before errors are recorded.
  if (entities == null) {
    return { entities, rawToKeyIndices: needsProvenance ? new Map() : null };
  }
  // Happy path: one valuesFromResults call, no WeakMap.
  if (!needsProvenance) {
    return { entities: valuesFromResults(entities, keys), rawToKeyIndices: null };
  }
  if (!Array.isArray(entities)) {
    return { entities: valuesFromResults(entities, keys), rawToKeyIndices: new Map() };
  }
  const rawLen = entities.length;
  const rawByObj = new WeakMap<object, number>();
  for (let i = 0; i < rawLen; i++) {
    const item = entities[i];
    if (item != null && typeof item === 'object') {
      rawByObj.set(item, i);
    }
  }
  const mapped = valuesFromResults(entities, keys);
  if (!Array.isArray(mapped)) {
    return { entities: mapped, rawToKeyIndices: new Map() };
  }
  const rawToKeyIndices = new Map<number, number[]>();
  for (let keyIdx = 0; keyIdx < mapped.length; keyIdx++) {
    const item = mapped[keyIdx];
    if (item == null || typeof item !== 'object') {
      continue;
    }
    const rawIdx = rawByObj.get(item);
    if (rawIdx == null || rawIdx < 0 || rawIdx >= rawLen) {
      continue;
    }
    let list = rawToKeyIndices.get(rawIdx);
    if (list == null) {
      list = [];
      rawToKeyIndices.set(rawIdx, list);
    }
    list.push(keyIdx);
  }
  return { entities: mapped, rawToKeyIndices };
}

type BatchAliasPrep = {
  keyOffset: number;
  keyCount: number;
  aliasIndex: number;
};

/**
 * Remap compiled/raw BatchFetch errors after `valuesFromResults`. The subgraph
 * path index belongs to the raw list; restore maps follow request-key order.
 */
export function remapBatchAliasErrors(
  ctx: BackboneExecutionContext,
  errors: NonNullable<ExecutionResult['errors']>,
  fieldName: string,
  prepared: readonly BatchAliasPrep[],
  aliases: ReadonlyArray<{ fieldAliasRestore?: MergeFieldAliasRestore }>,
  rawToKeyIndices: Map<number, number[]> | null,
): void {
  for (const error of errors) {
    const path = error.path;
    if (path?.length && path[0] === fieldName && typeof path[1] === 'number') {
      const rawIdx = path[1];
      const absKeyIndices =
        rawToKeyIndices == null ? [rawIdx] : (rawToKeyIndices.get(rawIdx) ?? []);
      if (absKeyIndices.length === 0) {
        ctx.errors.push(error);
        continue;
      }
      let remapped = false;
      for (const absKeyIdx of absKeyIndices) {
        let restore: MergeFieldAliasRestore | undefined;
        for (const prep of prepared) {
          if (absKeyIdx >= prep.keyOffset && absKeyIdx < prep.keyOffset + prep.keyCount) {
            restore = aliases[prep.aliasIndex]?.fieldAliasRestore;
            break;
          }
        }
        if (restore) {
          ctx.errors.push(
            relocatedError(error, [
              fieldName,
              absKeyIdx,
              ...restoreMergeFieldErrorPath(path.slice(2), restore),
            ]),
          );
          remapped = true;
          continue;
        }
        if (absKeyIdx !== rawIdx) {
          ctx.errors.push(relocatedError(error, [fieldName, absKeyIdx, ...path.slice(2)]));
          remapped = true;
        }
      }
      if (!remapped) {
        ctx.errors.push(error);
      }
      continue;
    }
    ctx.errors.push(error);
  }
}
