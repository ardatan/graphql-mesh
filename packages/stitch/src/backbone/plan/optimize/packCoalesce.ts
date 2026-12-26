import type { PlanDraftNode } from '../../types.js';
import {
  memoEntityTypeKey,
  memoFetchFlattenPaths,
  memoFetchPathKeys,
  memoSelectionSetKey,
} from '../planCaches.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { fetchDependsOn, tryAbsorbFetches } from './dependsOnCore.js';
import { applyFetchOrderUpdates, collectEntityFetchOrders } from './dependsOnMore.js';
import { entityTypeKey, selectionSetKey } from './fetchKeys.js';
import { fetchFlattenPaths } from './paths.js';

type EntityFetch = Extract<PlanDraftNode, { kind: 'Fetch' }>;

type FetchLoc = {
  fetch: EntityFetch;
  order: number;
  typeKey: string | null;
  selectionKey: string;
  pathKeys: Set<string>;
};

/**
 * Lazy pairwise depends-on table for the fetches in one coalesce pass.
 * The first check of a pair calls `check`. Later checks of the same pair read
 * the stored result, including across candidate pairs that share intervening
 * fetches.
 *
 * A row is allocated the first time its fetch is checked as the later side, and
 * only that row grows when an absorb adds fetches past its capacity.
 *
 * @internal Exported for table growth regressions.
 */
export class CoalesceDepends {
  private readonly index = new WeakMap<EntityFetch, number>();
  /** 0 unknown, 1 false, 2 true. Row is later, column is earlier. */
  private readonly rows: Array<Uint8Array | undefined> = [];

  constructor(
    private readonly check: (later: EntityFetch, earlier: EntityFetch) => boolean,
    private readonly initialCapacity: number,
  ) {}

  dependsOn(later: EntityFetch, earlier: EntityFetch): boolean {
    const laterIndex = this.indexOf(later);
    const earlierIndex = this.indexOf(earlier);
    let row = this.rows[laterIndex];
    if (!row || earlierIndex >= row.length) {
      row = this.growRow(laterIndex, earlierIndex);
    }
    const cached = row[earlierIndex]!;
    if (cached !== 0) {
      return cached === 2;
    }
    const value = this.check(later, earlier);
    row[earlierIndex] = value ? 2 : 1;
    return value;
  }

  private indexOf(fetch: EntityFetch): number {
    let index = this.index.get(fetch);
    if (index === undefined) {
      index = this.rows.push(undefined) - 1;
      this.index.set(fetch, index);
    }
    return index;
  }

  private growRow(rowIndex: number, column: number): Uint8Array {
    const previous = this.rows[rowIndex];
    const capacity = previous ? previous.length * 2 : this.initialCapacity;
    const row = new Uint8Array(Math.max(capacity, column + 1));
    if (previous) {
      row.set(previous);
    }
    this.rows[rowIndex] = row;
    return row;
  }
}

function locFor(fetch: EntityFetch, order: number, planCtx: PlanCtx): FetchLoc {
  const paths = memoFetchFlattenPaths(planCtx, fetch, () => fetchFlattenPaths(fetch));
  return {
    fetch,
    order,
    typeKey: memoEntityTypeKey(planCtx, fetch, () => entityTypeKey(fetch)),
    selectionKey: memoSelectionSetKey(planCtx, fetch, () => selectionSetKey(fetch.selectionSet)),
    pathKeys: memoFetchPathKeys(planCtx, fetch, paths),
  };
}

function mayAbsorb(a: FetchLoc, b: FetchLoc): boolean {
  if (!a.typeKey || a.typeKey !== b.typeKey) {
    return false;
  }
  if (a.selectionKey === b.selectionKey) {
    return true;
  }
  for (const key of a.pathKeys) {
    if (b.pathKeys.has(key)) {
      return true;
    }
  }
  return false;
}

/**
 * Same-path inventory coalesce. Candidate pairs are grouped by entity type so
 * the scan skips nodes that cannot absorb, while the first absorbable pair in
 * plan order still wins. Intervening depends-on checks reuse the first result
 * for each fetch pair in the pass. One tree rewrite follows the working-list
 * absorbs.
 */
export function coalesceSamePathEntityFields(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  const stitchingInfo = planCtx.stitchingInfo;
  const raw: Array<{ fetch: EntityFetch; order: number }> = [];
  collectEntityFetchOrders(root, raw, { n: 0 });
  if (raw.length < 2) {
    return root;
  }
  // Keep the original fetch orders and apply every absorb to a working list.
  // Rewriting the tree after each absorb recomputed intervening dependsOn on
  // fresh objects; the working list preserves first-pair order and rewrites once.
  const working: Array<{ fetch: EntityFetch; order: number } | null> = raw.map(loc => ({
    fetch: loc.fetch,
    order: loc.order,
  }));
  const updates = new Map<number, EntityFetch | null>();
  const depends = new CoalesceDepends(
    (later, earlier) => fetchDependsOn(stitchingInfo, later, earlier, undefined, planCtx),
    raw.length,
  );
  const dependsOnFetch = (later: EntityFetch, earlier: EntityFetch): boolean =>
    depends.dependsOn(later, earlier);
  let changed = false;
  for (let iter = 0; iter < 64; iter++) {
    const locs = working
      .filter((slot): slot is { fetch: EntityFetch; order: number } => slot != null)
      .map(slot => ({ ...locFor(slot.fetch, slot.order, planCtx), slot }));
    const fetches = locs.map(loc => loc.fetch);
    const byType = new Map<string, number[]>();
    for (let i = 0; i < locs.length; i++) {
      const key = locs[i]!.typeKey;
      if (!key) {
        continue;
      }
      let list = byType.get(key);
      if (!list) {
        list = [];
        byType.set(key, list);
      }
      list.push(i);
    }
    let absorbed = false;
    outer: for (let i = 0; i < locs.length; i++) {
      const a = locs[i]!;
      if (!a.typeKey) {
        continue;
      }
      const group = byType.get(a.typeKey);
      if (!group) {
        continue;
      }
      for (const j of group) {
        if (j <= i) {
          continue;
        }
        const b = locs[j]!;
        if (!mayAbsorb(a, b)) {
          continue;
        }
        const intervening = fetches.slice(i + 1, j);
        const result = tryAbsorbFetches(
          stitchingInfo,
          a.fetch,
          b.fetch,
          intervening,
          planCtx,
          dependsOnFetch,
        );
        if (!result) {
          continue;
        }
        const earlierIndex = working.findIndex(slot => slot?.order === a.order);
        const laterIndex = working.findIndex(slot => slot?.order === b.order);
        if (earlierIndex < 0 || laterIndex < 0) {
          continue;
        }
        working[earlierIndex] = result.earlier ? { fetch: result.earlier, order: a.order } : null;
        working[laterIndex] = result.later ? { fetch: result.later, order: b.order } : null;
        updates.set(a.order, result.earlier);
        updates.set(b.order, result.later);
        absorbed = true;
        changed = true;
        break outer;
      }
    }
    if (!absorbed) {
      break;
    }
  }
  if (!changed) {
    return root;
  }
  return applyFetchOrderUpdates(root, updates, { n: 0 }) ?? root;
}
