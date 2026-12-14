import { parentHasStitchedMergeKeyField, readStitchedMergeKeyField } from '../stitchKeyAlias.js';

/**
 * True when every merge-key leaf was selected onto `parent` (runtime
 * satisfiability). Explicit `null` counts as present (federation null-keys:
 * intermediate entity returned null) so downstream nodes skip silently.
 * Missing keys (`!(key in parent)`) → leftover node would send
 * `email: undefined` and produce a variable error instead of SATISFIABILITY_ERROR.
 */
export function parentHasMergeKeys(
  parent: Record<string, any>,
  keyFields: readonly string[],
): boolean {
  for (const key of keyFields) {
    if (!parentHasStitchedMergeKeyField(parent, key)) {
      return false;
    }
  }
  return true;
}

/** True when any merge-key leaf is explicitly null (null-key entity). */
export function parentHasNullMergeKey(
  parent: Record<string, any>,
  keyFields: readonly string[],
): boolean {
  for (const key of keyFields) {
    if (
      parentHasStitchedMergeKeyField(parent, key) &&
      readStitchedMergeKeyField(parent, key) == null
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Single pass over merge keys for the entity-batch parent loop.
 * - `ok`: every key present and at least one non-null (batchable)
 * - `nullKey`: every key present and at least one explicit null (skip silently)
 * - `missing`: some key absent (SATISFIABILITY)
 */
export function classifyParentMergeKeys(
  parent: Record<string, any>,
  keyFields: readonly string[],
): 'ok' | 'nullKey' | 'missing' {
  if (!keyFields.length) {
    return 'ok';
  }
  let sawNull = false;
  for (const key of keyFields) {
    if (!parentHasStitchedMergeKeyField(parent, key)) {
      return 'missing';
    }
    if (readStitchedMergeKeyField(parent, key) == null) {
      sawNull = true;
    }
  }
  return sawNull ? 'nullKey' : 'ok';
}
