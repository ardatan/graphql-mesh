import { relocatedError, type ExecutionResult } from '@graphql-tools/utils';
import { restoreMergeFieldErrorPath, type MergeFieldAliasRestore } from '../mergeEntry.js';
import type { BackboneExecutionContext } from '../types.js';

/** Marks a row reference that the executor returned at several positions. */
const REPEATED_RAW = -1;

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
  // Snapshot taken only for repeated references: the mapper may reorder in place.
  let rawWithRepeats: any[] | undefined;
  let nullRow: number | undefined;
  for (let i = 0; i < rawLen; i++) {
    const item = entities[i];
    if (item != null && typeof item === 'object') {
      if (rawByObj.has(item)) {
        rawWithRepeats ??= entities.slice();
        rawByObj.set(item, REPEATED_RAW);
      } else {
        rawByObj.set(item, i);
      }
    } else {
      nullRow = i;
    }
  }
  const mapped = valuesFromResults(entities, keys);
  if (!Array.isArray(mapped)) {
    return { entities: mapped, rawToKeyIndices: new Map() };
  }
  // Identity cannot tell repeated references apart, so position decides, and
  // only when the mapper left every row where it was.
  const keptPositions =
    rawWithRepeats != null &&
    mapped.length === rawLen &&
    rawWithRepeats.every((item, i) => item === mapped[i]);
  const rawToKeyIndices = new Map<number, number[]>();
  const unownedKeys: number[] = [];
  for (let keyIdx = 0; keyIdx < mapped.length; keyIdx++) {
    const item = mapped[keyIdx];
    let rawIdx = item != null && typeof item === 'object' ? rawByObj.get(item) : undefined;
    if (rawIdx === REPEATED_RAW && keptPositions) {
      rawIdx = keyIdx;
    }
    if (rawIdx == null || rawIdx === REPEATED_RAW) {
      unownedKeys.push(keyIdx);
      continue;
    }
    let list = rawToKeyIndices.get(rawIdx);
    if (list == null) {
      list = [];
      rawToKeyIndices.set(rawIdx, list);
    }
    list.push(keyIdx);
  }
  // A null row has no identity. It belongs to the one key left over when every
  // other row belongs to one key and that key holds null too. A new object there
  // can be a copy of another row, and several null rows cannot be told apart.
  if (
    nullRow != null &&
    unownedKeys.length === 1 &&
    mapped[unownedKeys[0]!] == null &&
    rawToKeyIndices.size === rawLen - 1 &&
    mapped.length === rawLen &&
    keys.length === rawLen
  ) {
    rawToKeyIndices.set(nullRow, unownedKeys);
  }
  return { entities: mapped, rawToKeyIndices };
}

type BatchAliasPrep = {
  keyOffset: number;
  keyCount: number;
  aliasIndex: number;
};

/**
 * Client path for an error whose row has no known owner (null row, copied row).
 * Generated aliases carry their entity alias index, so at most one restore map
 * normally applies. Returns undefined when none or several disagree.
 */
export function restoreUnownedErrorSuffix(
  suffix: ReadonlyArray<string | number>,
  restores: Iterable<MergeFieldAliasRestore | undefined>,
): Array<string | number> | undefined {
  let found: Array<string | number> | undefined;
  for (const restore of restores) {
    const restored = restoreMergeFieldErrorPath(suffix, restore);
    if (restored.every((segment, i) => segment === suffix[i])) {
      continue;
    }
    if (found != null && restored.some((segment, i) => segment !== found![i])) {
      return undefined;
    }
    found = restored;
  }
  return found;
}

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
        const suffix = restoreUnownedErrorSuffix(
          path.slice(2),
          prepared.map(prep => aliases[prep.aliasIndex]?.fieldAliasRestore),
        );
        ctx.errors.push(
          suffix == null ? error : relocatedError(error, [fieldName, rawIdx, ...suffix]),
        );
        continue;
      }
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
        } else if (absKeyIdx === rawIdx) {
          ctx.errors.push(error);
        } else {
          ctx.errors.push(relocatedError(error, [fieldName, absKeyIdx, ...path.slice(2)]));
        }
      }
      continue;
    }
    ctx.errors.push(error);
  }
}
