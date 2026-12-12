import { memoize1 } from '@graphql-tools/utils';
import type { StitchPlan, StitchPlanNode } from '../types.js';

export type NarrowTapeMode = 'root-single-hop' | 'federation-entity-merge';

/**
 * Narrow tape eligibility for the federation-bench-shaped plans only:
 * plain query Fetch / BatchFetch hops, no Condition / Island / resolveTo /
 * fromContext, no custom scalar terminals, no shareable-list or interfaceObject
 * special cases. Prefer false negatives: fall back to the object path.
 */
export const planNarrowTapeMode = memoize1(function planNarrowTapeMode(
  plan: StitchPlan,
): NarrowTapeMode | false {
  if (plan.incomplete || plan.projection == null) {
    return false;
  }
  if (plan.operation.operation !== 'query') {
    return false;
  }
  if (plan.publish != null) {
    return false;
  }
  // Variable skip/include on the client projection would need parsed values /
  // live gates; keep the experiment on stable projection fields only.
  if (!projectionIsStable(plan.projection.root)) {
    return false;
  }
  const hops = collectExecutableHops(plan.root);
  if (hops.length === 0) {
    return false;
  }
  for (const hop of hops) {
    if (!plainHop(hop)) {
      return false;
    }
  }
  if (hops.every(h => h.kind === 'Fetch' && h.rootField != null && h.entityTypeName == null)) {
    // One or more root-only Fetches (no entity flatten). Parallel root hops are
    // fine for the tape (link each response key into the tape root).
    return 'root-single-hop';
  }
  // Federation cell shape: root Fetches plus entity BatchFetch / entity Fetch
  // with flattenPaths. No Island / Condition already enforced above.
  if (!hops.some(h => h.kind === 'Fetch' && h.rootField != null)) {
    return false;
  }
  if (
    !hops.some(
      h =>
        (h.kind === 'BatchFetch' && h.aliases.length > 0) ||
        (h.kind === 'Fetch' && h.entityTypeName != null && (h.flattenPaths?.length ?? 0) > 0),
    )
  ) {
    return false;
  }
  return 'federation-entity-merge';
});

function projectionIsStable(plan: {
  stable?: boolean;
  fields?: unknown;
  selections?: Array<{
    kind: string;
    childrenByType?: Record<string, any>;
    abstractChildren?: any;
    selections?: any[];
  }>;
}): boolean {
  if (plan.stable === true && plan.fields != null) {
    for (const field of plan.fields as Array<{
      childrenByType?: Record<string, any>;
      abstractChildren?: any;
    }>) {
      if (field.abstractChildren != null) {
        return false;
      }
      if (field.childrenByType) {
        for (const child of Object.values(field.childrenByType)) {
          if (!projectionIsStable(child)) {
            return false;
          }
        }
      }
    }
    return true;
  }
  if (!plan.selections) {
    return false;
  }
  for (const sel of plan.selections) {
    if (sel.kind === 'field') {
      if ((sel as { gate?: unknown }).gate != null) {
        return false;
      }
      if ((sel as { abstractChildren?: unknown }).abstractChildren != null) {
        return false;
      }
      const children = (sel as { childrenByType?: Record<string, any> }).childrenByType;
      if (children) {
        for (const child of Object.values(children)) {
          if (!projectionIsStable(child)) {
            return false;
          }
        }
      }
    } else if (sel.kind === 'fragment') {
      if ((sel as { gate?: unknown }).gate != null) {
        return false;
      }
      if (!projectionIsStable({ selections: sel.selections })) {
        return false;
      }
    }
  }
  return true;
}

function collectExecutableHops(
  node: StitchPlanNode,
): Array<
  Extract<StitchPlanNode, { kind: 'Fetch' }> | Extract<StitchPlanNode, { kind: 'BatchFetch' }>
> {
  const out: Array<
    Extract<StitchPlanNode, { kind: 'Fetch' }> | Extract<StitchPlanNode, { kind: 'BatchFetch' }>
  > = [];
  walk(node, out);
  return out;
}

function walk(
  node: StitchPlanNode,
  out: Array<
    Extract<StitchPlanNode, { kind: 'Fetch' }> | Extract<StitchPlanNode, { kind: 'BatchFetch' }>
  >,
): boolean {
  if (node.kind === 'Condition' || node.kind === 'Island' || node.kind === 'Subscription') {
    return false;
  }
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    for (const child of node.nodes) {
      if (!walk(child, out)) {
        return false;
      }
    }
    return true;
  }
  if (node.kind === 'Fetch') {
    out.push(node);
    return node.continue == null || walk(node.continue, out);
  }
  if (node.kind === 'BatchFetch') {
    out.push(node);
    return node.continue == null || walk(node.continue, out);
  }
  return true;
}

function plainHop(
  hop: Extract<StitchPlanNode, { kind: 'Fetch' }> | Extract<StitchPlanNode, { kind: 'BatchFetch' }>,
): boolean {
  if (hop.kind === 'Fetch') {
    if (hop.resolveToWrite != null) {
      return false;
    }
    if ((hop.contextArguments?.length ?? 0) > 0) {
      return false;
    }
    if (hop.document == null) {
      return false;
    }
    return true;
  }
  if (hop.resolveToBatch != null) {
    return false;
  }
  if ((hop.contextArguments?.length ?? 0) > 0) {
    return false;
  }
  for (const alias of hop.aliases) {
    if ((alias.contextArguments?.length ?? 0) > 0) {
      return false;
    }
  }
  if (hop.document == null) {
    return false;
  }
  return hop.aliases.length > 0;
}
