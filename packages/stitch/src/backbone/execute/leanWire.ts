/**
 * Lean wire execute mode - plan-stamped hot path for plain federation plans.
 *
 * When enabled (wire final result + in-place projection):
 * - Hash remember/tryReuse skipped unless prefetch force-seeds the store
 * - Plan-stamped reuseFrom covers cross-node copy
 * - unwrapNullabilityAliases is identity when the payload has no aliases
 * - Entity merge assigns fields in place without FIELD_SUBSCHEMA / error maps
 * - Flatten collect uses compiled walkers
 *
 * {@link planEnablesLeanWire} still bails when the plan can cross-node reuse so
 * mixed Island / provides-on-interface plans keep the hash path by default.
 * All-thin lean schedules force leanWire on those federation plans separately
 * (see {@link executeQueryPlanSelection}) while keeping the hash store when
 * prefetch needs force-seed.
 *
 * Classic / Island / resolveTo / contextual paths stay on the full interpreter.
 */
import { OBJECT_SUBSCHEMA_SYMBOL } from '@graphql-tools/delegate';
import type { Subschema } from '@graphql-tools/delegate';
import { isDangerousObjectKey } from '@graphql-tools/utils';
import type { QueryPlan } from '../types.js';
import { planCanCrossEntityReuse } from './entityReuse.js';
import { mergeRuntimeTypenameFrom, readRuntimeTypename } from './runtimeTypename.js';

/** Plan qualifies for lean wire execute (structural, not a perf flag). */
export function planEnablesLeanWire(plan: QueryPlan): boolean {
  if (plan.incomplete) {
    return false;
  }
  if (plan.allowsInPlaceWireProjection !== true) {
    return false;
  }
  if (plan.publish != null) {
    return false;
  }
  // Cross-node hash reuse still needs the full store/try path for mixed /
  // abstract plans. All-thin schedules may still force leanWire in
  // runQueryPlan; prefetch plans keep hash remember for nested tryReuse.
  if (planCanCrossEntityReuse(plan.entityReusePlanIndex)) {
    return false;
  }
  return true;
}

/**
 * Assign entity hop fields into parent - single pass, no annotate / field maps.
 * Keeps OBJECT_SUBSCHEMA so wire projection can tell subgraph leaves apart.
 * Typename resolution matches {@link resolveMergedTypename} (concrete wins over
 * interface from a later hop).
 */
export function leanMergeEntityIntoParent(
  parent: Record<string, any>,
  entity: Record<string, any>,
  subschema: Subschema,
  resolveTypename?: (prior: string | undefined, next: string | undefined) => string | undefined,
): void {
  // Caller stamps planner-marked private aliases via selection before merge.
  // Unmarked client `__stitch_typename` aliases are ordinary response keys.
  for (const key in entity) {
    if (key === '__typename' || isDangerousObjectKey(key)) {
      continue;
    }
    const next = entity[key];
    const prior = parent[key];
    if (
      prior != null &&
      typeof prior === 'object' &&
      next != null &&
      typeof next === 'object' &&
      !Array.isArray(prior) &&
      !Array.isArray(next)
    ) {
      // Overlapping nested object: merge keys into the existing parent object
      // so shared identity / later hops keep the same reference.
      leanMergeEntityIntoParent(prior, next as Record<string, any>, subschema, resolveTypename);
      continue;
    }
    // Another subgraph already filled this object; a null adds nothing to it.
    if (next == null && prior != null && typeof prior === 'object') {
      continue;
    }
    // Shareable lists: keep parent list when lengths match and only typenames
    // differ (classic mergeShareableArrays / mergeEntityValuesInPlace) - assign
    // otherwise. Exclusive union members (different __typename) keep the
    // first-writer item; do not deep-merge OnlyA with OnlyB.
    if (Array.isArray(prior) && Array.isArray(next) && prior.length === next.length) {
      let onlyObjectSlots = true;
      for (let i = 0; i < prior.length; i++) {
        // A null item does not stop the merge of the items next to it.
        if (typeof (prior[i] ?? null) !== 'object' || typeof (next[i] ?? null) !== 'object') {
          onlyObjectSlots = false;
          break;
        }
      }
      if (onlyObjectSlots) {
        for (let i = 0; i < prior.length; i++) {
          const left = prior[i] as Record<string, any> | null | undefined;
          const right = next[i] as Record<string, any> | null | undefined;
          if (left == null || right == null) {
            prior[i] = left ?? right;
            continue;
          }
          const lt = readRuntimeTypename(left);
          const rt = readRuntimeTypename(right);
          if (lt != null && rt != null && lt !== rt) {
            // First-writer wins (matches mergeShareableArrays).
            continue;
          }
          leanMergeEntityIntoParent(left, right, subschema, resolveTypename);
        }
        continue;
      }
    }
    parent[key] = next;
  }
  const priorTypename = readRuntimeTypename(parent);
  const resultTypename = readRuntimeTypename(entity);
  const resolved = resolveTypename
    ? resolveTypename(priorTypename, resultTypename)
    : resultTypename;
  mergeRuntimeTypenameFrom(parent, entity, resolved);
  (parent as any)[OBJECT_SUBSCHEMA_SYMBOL] = subschema;
}

/** Root / list payload: stamp OBJECT_SUBSCHEMA on composites only (no deep maps). */
export function leanStampRootValue(value: any, subschema: Subschema): any {
  if (value == null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      leanStampRootValue(value[i], subschema);
    }
    return value;
  }
  (value as any)[OBJECT_SUBSCHEMA_SYMBOL] = subschema;
  return value;
}
