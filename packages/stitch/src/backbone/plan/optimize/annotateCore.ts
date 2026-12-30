import { Kind } from 'graphql';
import type { SelectionSetNode } from 'graphql';
import { collectExecutableNodes } from '../../planDependencies.js';
import type { PlanDraftNode } from '../../types.js';
import { rememberedProducers } from '../planCaches.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { assignDepsOnly } from './annotateMore.js';
import { fetchDependsOn, possibleProducers } from './dependsOnCore.js';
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
 * Annotate entity nodes that can copy fields from an earlier node they already
 * wait on (same entity type, covering selection — nested trees included).
 * Always on for queries. Adds a same-subgraph wait when a covering predecessor
 * would otherwise race the copy.
 */
export function annotateEntityReuse(root: PlanDraftNode, _planCtx: PlanCtx): PlanDraftNode {
  const nodes: Array<
    | Extract<PlanDraftNode, { kind: 'Fetch' }>
    | Extract<PlanDraftNode, { kind: 'BatchFetch' }>
    | Extract<PlanDraftNode, { kind: 'Island' }>
  > = [];
  collectExecutableNodes(root, nodes, {});
  const byId = new Map<string, (typeof nodes)[number]>();
  for (const h of nodes) {
    for (const id of h.completesIds?.length ? h.completesIds : h.id ? [h.id] : []) {
      byId.set(id, h);
    }
  }

  const coveringSources = (node: Extract<PlanDraftNode, { kind: 'Fetch' }>): string[] => {
    if (!node.entityTypeName || node.rootField) {
      return [];
    }
    const needed = node.selectionSet;
    const selfIds = new Set(
      node.completesIds?.length ? node.completesIds : node.id ? [node.id] : [],
    );
    const seen = new Set<string>();
    const out: string[] = [];
    const seedDeps = node.dependsOn;
    const stack = seedDeps != null && seedDeps.length > 0 ? [...seedDeps] : [];
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id) || selfIds.has(id)) continue;
      seen.add(id);
      const src = byId.get(id);
      if (!src || src === node) continue;
      const srcDeps = src.dependsOn;
      if (srcDeps != null) {
        for (const d of srcDeps) {
          if (!selfIds.has(d)) {
            stack.push(d);
          }
        }
      }
      if (src.kind === 'Fetch' && src.entityTypeName === node.entityTypeName) {
        if (selectionCovers(src.selectionSet, needed)) {
          const srcId = src.id ?? id;
          if (!selfIds.has(srcId)) {
            out.push(srcId);
          }
        }
      } else if (src.kind === 'Fetch' && src.rootField) {
        // Root may embed entity fields under flatten path - leaf cover only
        // when a root selection matches entity type fields directly.
        const rootSelections = src.rootFields?.length
          ? src.rootFields.map(field => field.selectionSet)
          : [src.selectionSet];
        if (rootSelections.some(selection => selection && selectionCovers(selection, needed))) {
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
          if (a.entityTypeName === node.entityTypeName && selectionCovers(a.selectionSet, needed)) {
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

  const rewrite = (node: PlanDraftNode): PlanDraftNode => {
    if (node.kind === 'Fetch' && node.entityTypeName && !node.rootField) {
      const reuseFrom = coveringSources(node);
      if (!reuseFrom.length) {
        return node;
      }
      const selfIds = new Set(
        node.completesIds?.length ? node.completesIds : node.id ? [node.id] : [],
      );
      const seed = node.dependsOn;
      const deps = seed != null && seed.length > 0 ? new Set(seed) : new Set<string>();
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
 * `serializeSequences`: mutations - later Sequence siblings wait on every node
 * completed by earlier siblings (document order / shared subgraph state).
 * Islands always gate their `continue` subgraph.
 */
export function annotateFetchDeps(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  // Mutations: Sequence siblings wait via dependsOn (document order).
  const serializeSequences = planCtx.operation.operation === 'mutation';
  const fetches: Array<Extract<PlanDraftNode, { kind: 'Fetch' }>> = [];
  collectExecutableFetches(root, fetches);
  if (!fetches.length) {
    // Still annotate Islands when the plan is Island-only.
    return assignDepsOnly(root, new Map(), { serializeSequences });
  }
  const ids = fetches.map((_, i) => `f${i}`);
  const depIds: string[][] = fetches.map(() => []);
  const fragments = planCtx.fragments;
  // For a few fetches, checking every pair costs less than building the index.
  const indexOf = fetches.length > 12 ? new Map(fetches.map((fetch, i) => [fetch, i])) : undefined;
  if (indexOf?.size === fetches.length) {
    const candidatesOf = possibleProducers(fetches, planCtx, true);
    for (let i = 0; i < fetches.length; i++) {
      const later = fetches[i]!;
      const found: number[] = [];
      const known = rememberedProducers(planCtx, later);
      for (const earlier of candidatesOf(later)) {
        if (
          earlier !== later &&
          (known?.among.has(earlier)
            ? known.producers.has(earlier)
            : fetchDependsOn(planCtx.stitchingInfo, later, earlier, fragments, planCtx))
        ) {
          found.push(indexOf.get(earlier)!);
        }
      }
      found.sort((a, b) => a - b);
      for (const j of found) {
        depIds[i]!.push(ids[j]!);
      }
    }
  } else {
    for (let i = 0; i < fetches.length; i++) {
      const known = rememberedProducers(planCtx, fetches[i]!);
      for (let j = 0; j < fetches.length; j++) {
        if (i === j) {
          continue;
        }
        const earlier = fetches[j]!;
        if (
          known?.among.has(earlier)
            ? known.producers.has(earlier)
            : fetchDependsOn(planCtx.stitchingInfo, fetches[i]!, earlier, fragments, planCtx)
        ) {
          depIds[i]!.push(ids[j]!);
        }
      }
    }
  }

  const fetchDepMap = new Map<number, { id: string; dependsOn: string[] }>();
  for (let i = 0; i < fetches.length; i++) {
    fetchDepMap.set(i, { id: ids[i]!, dependsOn: [...new Set(depIds[i]!)] });
  }
  return assignDepsOnly(root, fetchDepMap, { serializeSequences });
}
