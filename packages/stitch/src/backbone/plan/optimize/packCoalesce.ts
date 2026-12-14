import type { QueryPlanBuildNode } from '../../types.js';
import {
  memoEntityTypeKey,
  memoFetchFlattenPaths,
  memoFetchPathKeys,
  memoSelectionSetKey,
} from '../planCaches.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { tryAbsorbFetches } from './dependsOnCore.js';
import { applyFetchOrderUpdates, collectEntityFetchOrders } from './dependsOnMore.js';
import { entityTypeKey, selectionSetKey } from './fetchKeys.js';
import { fetchFlattenPaths } from './paths.js';

type EntityFetch = Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>;

type FetchLoc = {
  fetch: EntityFetch;
  order: number;
  typeKey: string | null;
  selectionKey: string;
  pathKeys: Set<string>;
};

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
 * plan order still wins. One tree rewrite follows each successful absorb so
 * intervening depends-on sets stay the same as the previous pair walk.
 */
export function coalesceSamePathEntityFields(
  root: QueryPlanBuildNode,
  planCtx: PlanCtx,
): QueryPlanBuildNode {
  const stitchingInfo = planCtx.stitchingInfo;
  let current = root;
  for (let iter = 0; iter < 64; iter++) {
    const raw: Array<{ fetch: EntityFetch; order: number }> = [];
    collectEntityFetchOrders(current, raw, { n: 0 });
    const locs = raw.map(loc => locFor(loc.fetch, loc.order, planCtx));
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
    let absorbed: {
      earlierOrder: number;
      laterOrder: number;
      earlier: EntityFetch | null;
      later: EntityFetch | null;
    } | null = null;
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
        const result = tryAbsorbFetches(stitchingInfo, a.fetch, b.fetch, intervening, planCtx);
        if (!result) {
          continue;
        }
        absorbed = {
          earlierOrder: a.order,
          laterOrder: b.order,
          earlier: result.earlier,
          later: result.later,
        };
        break outer;
      }
    }
    if (!absorbed) {
      return current;
    }
    const updates = new Map<number, EntityFetch | null>();
    updates.set(absorbed.earlierOrder, absorbed.earlier);
    updates.set(absorbed.laterOrder, absorbed.later);
    current = applyFetchOrderUpdates(current, updates, { n: 0 }) ?? current;
  }
  return current;
}
