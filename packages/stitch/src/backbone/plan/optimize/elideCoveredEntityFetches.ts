import { Kind, type DirectiveNode, type SelectionNode, type SelectionSetNode } from 'graphql';
import type { PlanDraftNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { directivesGateKey } from '../selection/setBasics.js';
import { subschemaObjectId } from './fetchKeys.js';

type PathSeg = string | number;

type CoveredProducer = {
  /** Plan node id that completes this producer (for wait rewrite on elide). */
  id?: string;
  /** Extra completion ids the producer satisfies. */
  completesIds?: readonly string[];
  subId: string;
  entityTypeName: string;
  flattenPath: PathSeg[];
  selectionSet: SelectionSetNode;
};

type FieldSel = {
  field: Extract<SelectionNode, { kind: 'Field' }>;
  /** True when this field (or an enclosing inline fragment) carries @include/@skip. */
  gated: boolean;
  gateKey: string;
};

function pathPrefixEquals(longer: PathSeg[], prefix: PathSeg[]): boolean {
  if (longer.length <= prefix.length) {
    return false;
  }
  for (let i = 0; i < prefix.length; i++) {
    if (longer[i] !== prefix[i]) {
      return false;
    }
  }
  return true;
}

function isSkipInclude(dirs: readonly DirectiveNode[] | undefined): boolean {
  if (dirs == null || dirs.length === 0) {
    return false;
  }
  for (const d of dirs) {
    if (d.name.value === 'include' || d.name.value === 'skip') {
      return true;
    }
  }
  return false;
}

/** Ungated field walk — path descent does not need gate fingerprints. */
function plainFieldSelections(
  selectionSet: SelectionSetNode,
): Array<Extract<SelectionNode, { kind: 'Field' }>> {
  const out: Array<Extract<SelectionNode, { kind: 'Field' }>> = [];
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      out.push(sel);
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      out.push(...plainFieldSelections(sel.selectionSet));
    }
  }
  return out;
}

function gatedFieldSelections(
  selectionSet: SelectionSetNode,
  inheritedGated = false,
  inheritedGateKey = '',
): FieldSel[] {
  const out: FieldSel[] = [];
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      const fieldGated = isSkipInclude(sel.directives);
      const gated = inheritedGated || fieldGated;
      const gateKey = gated ? inheritedGateKey || directivesGateKey(sel.directives) : '';
      out.push({ field: sel, gated, gateKey });
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      const fragGated = isSkipInclude(sel.directives);
      out.push(
        ...gatedFieldSelections(
          sel.selectionSet,
          inheritedGated || fragGated,
          inheritedGateKey || (fragGated ? directivesGateKey(sel.directives) : ''),
        ),
      );
    }
  }
  return out;
}

function selectionHasSkipInclude(selectionSet: SelectionSetNode): boolean {
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      if (isSkipInclude(sel.directives)) {
        return true;
      }
      if (sel.selectionSet != null && selectionHasSkipInclude(sel.selectionSet)) {
        return true;
      }
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      if (isSkipInclude(sel.directives)) {
        return true;
      }
      if (selectionHasSkipInclude(sel.selectionSet)) {
        return true;
      }
    }
  }
  return false;
}

function selectionAtPath(selectionSet: SelectionSetNode, path: PathSeg[]): SelectionSetNode | null {
  let current: SelectionSetNode | null = selectionSet;
  for (const seg of path) {
    if (typeof seg === 'number') {
      continue;
    }
    if (current == null) {
      return null;
    }
    let next: SelectionSetNode | null = null;
    for (const field of plainFieldSelections(current)) {
      const key = field.alias?.value ?? field.name.value;
      if (key === seg) {
        next = field.selectionSet ?? null;
        break;
      }
    }
    current = next;
  }
  return current;
}

/** Cover check without gate accounting (common sticky plan path). */
function selectionCoversPlain(have: SelectionSetNode, needed: SelectionSetNode): boolean {
  const haveFields = plainFieldSelections(have);
  for (const need of plainFieldSelections(needed)) {
    if (need.name.value === '__typename') {
      continue;
    }
    const key = need.alias?.value ?? need.name.value;
    let match: typeof need | undefined;
    for (const h of haveFields) {
      const hk = h.alias?.value ?? h.name.value;
      if (hk === key) {
        match = h;
        break;
      }
    }
    if (match == null) {
      return false;
    }
    if (need.selectionSet != null) {
      if (
        match.selectionSet == null ||
        !selectionCoversPlain(match.selectionSet, need.selectionSet)
      ) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Producer `have` covers needed fields only when gated producer selections
 * also gate the consumer the same way. A gated producer field must not cover
 * an unconditional consumer need (variable may disable the producer).
 */
function selectionCovers(have: SelectionSetNode, needed: SelectionSetNode): boolean {
  // Hot path: no @skip/@include anywhere → skip gate fingerprint work.
  if (!selectionHasSkipInclude(have) && !selectionHasSkipInclude(needed)) {
    return selectionCoversPlain(have, needed);
  }
  const haveFields = gatedFieldSelections(have);
  for (const need of gatedFieldSelections(needed)) {
    if (need.field.name.value === '__typename') {
      continue;
    }
    const key = need.field.alias?.value ?? need.field.name.value;
    let match: FieldSel | undefined;
    for (const h of haveFields) {
      const hk = h.field.alias?.value ?? h.field.name.value;
      if (hk === key) {
        match = h;
        break;
      }
    }
    if (match == null) {
      return false;
    }
    // Gated producer cannot cover an unconditional need.
    if (match.gated && !need.gated) {
      return false;
    }
    // Differently gated same-key fields are not interchangeable.
    if (match.gated && need.gated && match.gateKey !== need.gateKey) {
      return false;
    }
    if (need.field.selectionSet != null) {
      if (
        match.field.selectionSet == null ||
        !selectionCovers(match.field.selectionSet, need.field.selectionSet)
      ) {
        return false;
      }
    }
  }
  return true;
}

function coveringProducersForFetch(
  fetch: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  producers: CoveredProducer[],
): CoveredProducer[] | null {
  if (fetch.entityTypeName == null || fetch.rootField != null || !fetch.flattenPaths?.length) {
    return null;
  }
  const subId = subschemaObjectId(fetch.subschema as object);
  const covering: CoveredProducer[] = [];
  const seen = new Set<CoveredProducer>();
  for (const path of fetch.flattenPaths) {
    let coveredThisPath = false;
    for (const p of producers) {
      if (p.subId !== subId || p.entityTypeName !== fetch.entityTypeName) {
        continue;
      }
      if (!pathPrefixEquals(path, p.flattenPath)) {
        continue;
      }
      const tip = selectionAtPath(p.selectionSet, path.slice(p.flattenPath.length));
      if (tip != null && selectionCovers(tip, fetch.selectionSet)) {
        coveredThisPath = true;
        if (!seen.has(p)) {
          seen.add(p);
          covering.push(p);
        }
        break;
      }
    }
    if (!coveredThisPath) {
      return null;
    }
  }
  return covering;
}

function collectProducers(node: PlanDraftNode, into: CoveredProducer[]): void {
  if (node.kind === 'BatchFetch') {
    const subId = subschemaObjectId(node.subschema as object);
    for (const alias of node.aliases) {
      for (const fp of alias.flattenPaths) {
        into.push({
          id: node.id,
          completesIds: node.completesIds,
          subId,
          entityTypeName: alias.entityTypeName,
          flattenPath: fp,
          selectionSet: alias.selectionSet,
        });
      }
    }
    if (node.continue) {
      collectProducers(node.continue, into);
    }
    return;
  }
  if (node.kind === 'Fetch') {
    if (node.entityTypeName && node.flattenPaths?.length) {
      const subId = subschemaObjectId(node.subschema as object);
      for (const fp of node.flattenPaths) {
        into.push({
          id: node.id,
          completesIds: node.completesIds,
          subId,
          entityTypeName: node.entityTypeName,
          flattenPath: fp,
          selectionSet: node.selectionSet,
        });
      }
    }
    if (node.continue) {
      collectProducers(node.continue, into);
    }
    return;
  }
  if (node.kind === 'Island' || node.kind === 'Subscription') {
    if (node.continue) {
      collectProducers(node.continue, into);
    }
    return;
  }
  if (node.kind === 'Condition') {
    if (node.ifClause) {
      collectProducers(node.ifClause, into);
    }
    if (node.elseClause) {
      collectProducers(node.elseClause, into);
    }
    return;
  }
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    for (const child of node.nodes) {
      collectProducers(child, into);
    }
  }
}

function producerWaitIds(producers: CoveredProducer[]): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const p of producers) {
    if (p.id != null && !seen.has(p.id)) {
      seen.add(p.id);
      ids.push(p.id);
    }
    if (p.completesIds) {
      for (const cid of p.completesIds) {
        if (!seen.has(cid)) {
          seen.add(cid);
          ids.push(cid);
        }
      }
    }
  }
  return ids;
}

function recordElidedIds(
  fetch: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  covering: CoveredProducer[],
  replacements: Map<string, string[]>,
): void {
  const waitIds = producerWaitIds(covering);
  if (!waitIds.length) {
    return;
  }
  const elided: string[] = [];
  if (fetch.id != null) {
    elided.push(fetch.id);
  }
  if (fetch.completesIds) {
    for (const cid of fetch.completesIds) {
      elided.push(cid);
    }
  }
  for (const id of elided) {
    const prior = replacements.get(id);
    if (prior == null) {
      replacements.set(id, waitIds);
    } else {
      const seen = new Set(prior);
      for (const w of waitIds) {
        if (!seen.has(w)) {
          prior.push(w);
          seen.add(w);
        }
      }
    }
  }
}

function rewriteDependsOn(node: PlanDraftNode, replacements: Map<string, string[]>): PlanDraftNode {
  if (!replacements.size) {
    return node;
  }
  const mapDeps = (deps: string[] | undefined): string[] | undefined => {
    if (deps == null || deps.length === 0) {
      return deps;
    }
    const next: string[] = [];
    const seen = new Set<string>();
    for (const d of deps) {
      const reps = replacements.get(d);
      if (reps != null) {
        for (const r of reps) {
          if (!seen.has(r)) {
            seen.add(r);
            next.push(r);
          }
        }
      } else if (!seen.has(d)) {
        seen.add(d);
        next.push(d);
      }
    }
    return next;
  };

  if (node.kind === 'Fetch' || node.kind === 'BatchFetch' || node.kind === 'Island') {
    const dependsOn = mapDeps(node.dependsOn);
    const continueNode =
      'continue' in node && node.continue
        ? rewriteDependsOn(node.continue, replacements)
        : undefined;
    if (
      dependsOn === node.dependsOn &&
      continueNode === ('continue' in node ? node.continue : undefined)
    ) {
      return node;
    }
    return {
      ...node,
      ...(dependsOn !== node.dependsOn ? { dependsOn } : {}),
      ...(continueNode != null ? { continue: continueNode } : {}),
    };
  }
  if (node.kind === 'Subscription') {
    if (!node.continue) {
      return node;
    }
    const continueNode = rewriteDependsOn(node.continue, replacements);
    return continueNode === node.continue ? node : { ...node, continue: continueNode };
  }
  if (node.kind === 'Condition') {
    return {
      ...node,
      ifClause: node.ifClause ? rewriteDependsOn(node.ifClause, replacements) : undefined,
      elseClause: node.elseClause ? rewriteDependsOn(node.elseClause, replacements) : undefined,
    };
  }
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    return {
      ...node,
      nodes: node.nodes.map(c => rewriteDependsOn(c, replacements)),
    };
  }
  return node;
}

/**
 * Drop entity Fetches whose parents are already hydrated by an earlier
 * BatchFetch/Fetch selection along a path prefix (nested objects in the
 * producer's response already carry the needed leaves).
 *
 * When a Fetch is elided, dependents that waited only on it are rewritten to
 * wait on the covering producer so stripDependsOnCycles does not orphan them.
 */
export function elideCoveredEntityFetches(node: PlanDraftNode, _planCtx: PlanCtx): PlanDraftNode {
  const producers: CoveredProducer[] = [];
  collectProducers(node, producers);
  if (!producers.length) {
    return node;
  }
  const replacements = new Map<string, string[]>();
  const elided = elideNode(node, producers, replacements);
  return rewriteDependsOn(elided, replacements);
}

function elideNode(
  node: PlanDraftNode,
  producers: CoveredProducer[],
  replacements: Map<string, string[]>,
): PlanDraftNode {
  if (node.kind === 'Fetch') {
    const covering = coveringProducersForFetch(node, producers);
    if (covering != null) {
      recordElidedIds(node, covering, replacements);
      // Keep continuation work the covering producer does not select.
      return node.continue
        ? elideNode(node.continue, producers, replacements)
        : { kind: 'Parallel', nodes: [] };
    }
    if (node.continue) {
      return { ...node, continue: elideNode(node.continue, producers, replacements) };
    }
    return node;
  }
  if (node.kind === 'BatchFetch') {
    if (node.continue) {
      return { ...node, continue: elideNode(node.continue, producers, replacements) };
    }
    return node;
  }
  if (node.kind === 'Island' || node.kind === 'Subscription') {
    if (node.continue) {
      return { ...node, continue: elideNode(node.continue, producers, replacements) };
    }
    return node;
  }
  if (node.kind === 'Condition') {
    return {
      ...node,
      ifClause: node.ifClause ? elideNode(node.ifClause, producers, replacements) : undefined,
      elseClause: node.elseClause ? elideNode(node.elseClause, producers, replacements) : undefined,
    };
  }
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    const nodes = node.nodes
      .map(c => elideNode(c, producers, replacements))
      .flatMap(c => {
        if ((c.kind === 'Parallel' || c.kind === 'Sequence') && c.nodes.length === 0) {
          return [];
        }
        if ((c.kind === 'Parallel' || c.kind === 'Sequence') && c.nodes.length === 1) {
          return [c.nodes[0]!];
        }
        return [c];
      });
    if (nodes.length === 0) {
      return { kind: 'Parallel', nodes: [] };
    }
    if (nodes.length === 1) {
      return nodes[0]!;
    }
    return { ...node, nodes };
  }
  return node;
}
