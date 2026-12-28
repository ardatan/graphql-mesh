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
  /** null = rows are in key order, or happy-path (no error remap). */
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
  // Snapshot: the mapper may reorder in place.
  const raw = entities.slice();
  const rawByObj = new WeakMap<object, number>();
  for (let i = 0; i < rawLen; i++) {
    const item = raw[i];
    if (item != null && typeof item === 'object') {
      rawByObj.set(item, rawByObj.has(item) ? REPEATED_RAW : i);
    }
  }
  const mapped = valuesFromResults(entities, keys);
  if (!Array.isArray(mapped)) {
    return { entities: mapped, rawToKeyIndices: new Map() };
  }
  // Identity cannot tell one null row or repeated references apart, so position
  // decides, and only when the mapper left every row where it was. Several null
  // rows look the same after a reorder, so position cannot decide for them.
  const keptPositions = mapped.length === rawLen && raw.every((item, i) => item === mapped[i]);
  if (keptPositions && raw.filter(item => item == null).length < 2) {
    return { entities: mapped, rawToKeyIndices: null };
  }
  const rawToKeyIndices = new Map<number, number[]>();
  let hasUnknownRow = false;
  for (let keyIdx = 0; keyIdx < mapped.length; keyIdx++) {
    const item = mapped[keyIdx];
    if (item == null || typeof item !== 'object') {
      continue;
    }
    const rawIdx = keptPositions ? keyIdx : rawByObj.get(item);
    if (rawIdx == null || rawIdx === REPEATED_RAW) {
      hasUnknownRow = true;
      continue;
    }
    let list = rawToKeyIndices.get(rawIdx);
    if (list == null) {
      list = [];
      rawToKeyIndices.set(rawIdx, list);
    }
    list.push(keyIdx);
  }
  // A moved null row has a known owner only when it is the one row left over.
  // Otherwise the null can also stand for a row that the mapper dropped.
  if (!hasUnknownRow && rawToKeyIndices.size === rawLen - 1) {
    const rawNull = onlyNullIndex(raw);
    const mappedNull = onlyNullIndex(mapped);
    if (rawNull != null && mappedNull != null) {
      rawToKeyIndices.set(rawNull, [mappedNull]);
    }
  }
  return { entities: mapped, rawToKeyIndices };
}

function onlyNullIndex(rows: readonly any[]): number | undefined {
  const index = rows.findIndex(row => row == null);
  return index >= 0 && rows.findLastIndex(row => row == null) === index ? index : undefined;
}
