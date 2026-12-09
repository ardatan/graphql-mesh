import { Kind } from 'graphql';
import type { FragmentDefinitionNode, SelectionSetNode } from 'graphql';
import type { StitchingInfo } from '@graphql-tools/delegate';
import { collectExecutableHops } from '../../planSchedule.js';
import type { StitchPlanNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { assignDepsOnly } from './annotateMore.js';
import { fetchDependsOn } from './dependsOnCore.js';
import { collectExecutableFetches } from './peelMore.js';
import { unionSelectionSets } from './requiresMore.js';

/**
 * Field response-key → nested selection (null = leaf). Inline fragments are
 * flattened into the map (union). Fragment spreads → null (unprovable).
 */
export function collectFieldTrees(
  ss: SelectionSetNode,
): Map<string, SelectionSetNode | null> | null {
  const m = new Map<string, SelectionSetNode | null>();
  for (const sel of ss.selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value === '__typename') {
        continue;
      }
      const key = sel.alias?.value ?? sel.name.value;
      const nested = sel.selectionSet ?? null;
      const prior = m.get(key);
      if (nested != null && prior != null) {
        m.set(key, unionSelectionSets(prior, nested));
      } else if (nested != null && (prior === undefined || prior === null)) {
        m.set(key, nested);
      } else if (!m.has(key)) {
        m.set(key, nested);
      }
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      const inner = collectFieldTrees(sel.selectionSet);
      if (!inner) {
        return null;
      }
      for (const [k, v] of inner) {
        const prior = m.get(k);
        if (v != null && prior != null) {
          m.set(k, unionSelectionSets(prior, v));
        } else if (v != null && (prior === undefined || prior === null)) {
          m.set(k, v);
        } else if (!m.has(k)) {
          m.set(k, v);
        }
      }
    } else {
      return null;
    }
  }
  return m;
}

/**
 * True when `source` selection covers every field (incl. nested trees) that
 * `needed` asks for. Inline fragments on `needed` are treated as always-needed
 * (plan-time; no runtime typename).
 */
export function selectionCovers(source: SelectionSetNode, needed: SelectionSetNode): boolean {
  const have = collectFieldTrees(source);
  if (!have) {
    return false;
  }
  for (const sel of needed.selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value === '__typename') {
        continue;
      }
      const key = sel.alias?.value ?? sel.name.value;
      if (!have.has(key)) {
        return false;
      }
      if (sel.selectionSet) {
        const srcNested = have.get(key);
        if (!srcNested) {
          return false;
        }
        if (!selectionCovers(srcNested, sel.selectionSet)) {
          return false;
        }
      }
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      if (!selectionCovers(source, sel.selectionSet)) {
        return false;
      }
    } else {
      return false;
    }
  }
  return true;
}

/**
 * Annotate entity hops that can copy fields from an earlier hop they already
 * wait on (same entity type, covering selection — nested trees included).
 * Always on for queries. Adds a same-subgraph wait when a covering predecessor
 * would otherwise race the copy.
 */
export function annotateEntityReuse(root: StitchPlanNode): StitchPlanNode {
  const hops: Array<
    | Extract<StitchPlanNode, { kind: 'Fetch' }>
    | Extract<StitchPlanNode, { kind: 'BatchFetch' }>
    | Extract<StitchPlanNode, { kind: 'Island' }>
  > = [];
  collectExecutableHops(root, hops, {});
  const byId = new Map<string, (typeof hops)[number]>();
  for (const h of hops) {
    for (const id of h.completesIds?.length ? h.completesIds : h.id ? [h.id] : []) {
      byId.set(id, h);
    }
  }

  const coveringSources = (hop: Extract<StitchPlanNode, { kind: 'Fetch' }>): string[] => {
    if (!hop.entityTypeName || hop.rootField) {
      return [];
    }
    const needed = hop.selectionSet;
    const selfIds = new Set(hop.completesIds?.length ? hop.completesIds : hop.id ? [hop.id] : []);
    const seen = new Set<string>();
    const out: string[] = [];
    const stack = [...(hop.dependsOn ?? [])];
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id) || selfIds.has(id)) continue;
      seen.add(id);
      const src = byId.get(id);
      if (!src || src === hop) continue;
      for (const d of src.dependsOn ?? []) {
        if (!selfIds.has(d)) {
          stack.push(d);
        }
      }
      if (src.kind === 'Fetch' && src.entityTypeName === hop.entityTypeName) {
        if (selectionCovers(src.selectionSet, needed)) {
          const srcId = src.id ?? id;
          if (!selfIds.has(srcId)) {
            out.push(srcId);
          }
        }
      } else if (src.kind === 'Fetch' && src.rootField) {
        // Root may embed entity fields under flatten path - leaf cover only
        // when root selectionSet matches entity type fields directly.
        if (src.selectionSet && selectionCovers(src.selectionSet, needed)) {
          const srcId = src.id ?? id;
          if (!selfIds.has(srcId)) {
            out.push(srcId);
          }
        }
      } else if (src.kind === 'BatchFetch') {
        // resolveToBatch selectionSet is the remote return type, not parent
        // entity fields — do not treat it as a reuse source.
        if (src.resolveToBatch) {
          continue;
        }
        for (const a of src.aliases) {
          if (a.entityTypeName === hop.entityTypeName && selectionCovers(a.selectionSet, needed)) {
            const srcId = src.id ?? id;
            if (!selfIds.has(srcId)) {
              out.push(srcId);
            }
            break;
          }
        }
      }
    }
    return out;
  };

  const rewrite = (node: StitchPlanNode): StitchPlanNode => {
    if (node.kind === 'Fetch' && node.entityTypeName && !node.rootField) {
      const reuseFrom = coveringSources(node);
      if (!reuseFrom.length) {
        return node;
      }
      const selfIds = new Set(
        node.completesIds?.length ? node.completesIds : node.id ? [node.id] : [],
      );
      const deps = new Set(node.dependsOn ?? []);
      for (const id of reuseFrom) {
        if (!selfIds.has(id)) {
          deps.add(id);
        }
      }
      return {
        ...node,
        reuseFrom: reuseFrom.filter(id => !selfIds.has(id)),
        dependsOn: [...deps].filter(id => !selfIds.has(id)),
      };
    }
    if (node.kind === 'BatchFetch') {
      return node.continue ? { ...node, continue: rewrite(node.continue) } : node;
    }
    if (
      node.kind === 'Island' ||
      node.kind === 'Subscription' ||
      (node.kind === 'Fetch' && node.continue)
    ) {
      return {
        ...node,
        continue: node.continue ? rewrite(node.continue) : undefined,
      };
    }
    if (node.kind === 'Condition') {
      return {
        ...node,
        ifClause: node.ifClause ? rewrite(node.ifClause) : undefined,
        elseClause: node.elseClause ? rewrite(node.elseClause) : undefined,
      };
    }
    if (node.kind === 'Sequence' || node.kind === 'Parallel') {
      return { kind: node.kind, nodes: node.nodes.map(rewrite) };
    }
    return node;
  };
  return rewrite(root);
}

/**
 * Attach id/dependsOn for dataflow execute from `fetchDependsOn` (path /
 * @requires / keys). Final plans flatten Sequence/Parallel afterward.
 *
 * `serializeSequences`: mutations - later Sequence siblings wait on every hop
 * completed by earlier siblings (document order / shared subgraph state).
 * Islands always gate their `continue` subgraph.
 */
export function annotateFetchDeps(
  root: StitchPlanNode,
  stitchingInfo: StitchingInfo,
  opts: {
    serializeSequences?: boolean;
    fragments?: Record<string, FragmentDefinitionNode>;
    planCtx?: PlanCtx;
  } = {},
): StitchPlanNode {
  const fetches: Array<Extract<StitchPlanNode, { kind: 'Fetch' }>> = [];
  collectExecutableFetches(root, fetches);
  if (!fetches.length) {
    // Still annotate Islands when the plan is Island-only.
    return assignDepsOnly(root, new Map(), {
      serializeSequences: opts.serializeSequences === true,
    });
  }
  const ids = fetches.map((_, i) => `f${i}`);
  const depIds: string[][] = fetches.map(() => []);
  const fragments = opts.fragments ?? opts.planCtx?.fragments;
  for (let i = 0; i < fetches.length; i++) {
    for (let j = 0; j < fetches.length; j++) {
      if (i === j) {
        continue;
      }
      if (fetchDependsOn(stitchingInfo, fetches[i]!, fetches[j]!, fragments, opts.planCtx)) {
        depIds[i]!.push(ids[j]!);
      }
    }
  }

  const fetchDepMap = new Map<number, { id: string; dependsOn: string[] }>();
  for (let i = 0; i < fetches.length; i++) {
    fetchDepMap.set(i, { id: ids[i]!, dependsOn: [...new Set(depIds[i]!)] });
  }
  return assignDepsOnly(root, fetchDepMap, {
    serializeSequences: opts.serializeSequences === true,
  });
}
