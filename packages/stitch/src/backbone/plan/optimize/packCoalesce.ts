import type { StitchingInfo } from '@graphql-tools/delegate';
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
 * The first check of a pair still calls {@link fetchDependsOn}. Later checks
 * of the same pair read the stored result, including across candidate pairs
 * that share intervening fetches.
 */
class CoalesceDepends {
  private readonly index = new WeakMap<EntityFetch, number>();
  private readonly nodes: EntityFetch[] = [];
  /** 0 unknown, 1 false, 2 true. Row is later, column is earlier. */
  private readonly rows: Uint8Array[] = [];

  constructor(
    private readonly stitchingInfo: StitchingInfo,
    private readonly planCtx: PlanCtx,
  ) {}

  dependsOn(later: EntityFetch, earlier: EntityFetch): boolean {
    const laterIndex = this.ensure(later);
    const earlierIndex = this.ensure(earlier);
    const row = this.rows[laterIndex]!;
    const cached = row[earlierIndex]!;
    if (cached !== 0) {
      return cached === 2;
    }
    const value = fetchDependsOn(this.stitchingInfo, later, earlier, undefined, this.planCtx);
    row[earlierIndex] = value ? 2 : 1;
    return value;
  }

  private ensure(fetch: EntityFetch): number {
    const existing = this.index.get(fetch);
    if (existing != null) {
      return existing;
    }
    const id = this.nodes.length;
    this.index.set(fetch, id);
    this.nodes.push(fetch);
    for (let i = 0; i < this.rows.length; i++) {
      const next = new Uint8Array(id + 1);
      next.set(this.rows[i]!);
      this.rows[i] = next;
    }
    this.rows.push(new Uint8Array(id + 1));
    return id;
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
  const depends = new CoalesceDepends(stitchingInfo, planCtx);
  const dependsOnFetch = (later: EntityFetch, earlier: EntityFetch): boolean =>
    depends.dependsOn(later, earlier);
  let changed = false;
  for (let iter = 0; iter < 64; iter++) {
    const locs = working
      .filter((slot): slot is { fetch: EntityFetch; order: number } => slot != null)
      .map(slot => ({ ...locFor(slot.fetch, slot.order, planCtx), slot }));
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
        const intervening = locs.slice(i + 1, j).map(loc => loc.fetch);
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
