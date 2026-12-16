import { Kind, type SelectionNode, type SelectionSetNode } from 'graphql';
import type { PlanDraftNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { subschemaObjectId } from './fetchKeys.js';

type PathSeg = string | number;

type CoveredProducer = {
  subId: string;
  entityTypeName: string;
  flattenPath: PathSeg[];
  selectionSet: SelectionSetNode;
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

function fieldSelections(
  selectionSet: SelectionSetNode,
): Array<Extract<SelectionNode, { kind: 'Field' }>> {
  const out: Array<Extract<SelectionNode, { kind: 'Field' }>> = [];
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      out.push(sel);
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      out.push(...fieldSelections(sel.selectionSet));
    }
  }
  return out;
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
    for (const field of fieldSelections(current)) {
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

function selectionCovers(have: SelectionSetNode, needed: SelectionSetNode): boolean {
  for (const need of fieldSelections(needed)) {
    if (need.name.value === '__typename') {
      continue;
    }
    const key = need.alias?.value ?? need.name.value;
    let match: typeof need | undefined;
    for (const h of fieldSelections(have)) {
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
      if (match.selectionSet == null || !selectionCovers(match.selectionSet, need.selectionSet)) {
        return false;
      }
    }
  }
  return true;
}

function fetchCoveredByProducer(
  fetch: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  producers: CoveredProducer[],
): boolean {
  if (fetch.entityTypeName == null || fetch.rootField != null || !fetch.flattenPaths?.length) {
    return false;
  }
  const subId = subschemaObjectId(fetch.subschema as object);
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
        break;
      }
    }
    if (!coveredThisPath) {
      return false;
    }
  }
  return true;
}

function collectProducers(node: PlanDraftNode, into: CoveredProducer[]): void {
  if (node.kind === 'BatchFetch') {
    const subId = subschemaObjectId(node.subschema as object);
    for (const alias of node.aliases) {
      for (const fp of alias.flattenPaths) {
        into.push({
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

/**
 * Drop entity Fetches whose parents are already hydrated by an earlier
 * BatchFetch/Fetch selection along a path prefix (nested objects in the
 * producer's response already carry the needed leaves).
 */
export function elideCoveredEntityFetches(node: PlanDraftNode, _planCtx: PlanCtx): PlanDraftNode {
  const producers: CoveredProducer[] = [];
  collectProducers(node, producers);
  if (!producers.length) {
    return node;
  }
  return elideNode(node, producers);
}

function elideNode(node: PlanDraftNode, producers: CoveredProducer[]): PlanDraftNode {
  if (node.kind === 'Fetch') {
    if (fetchCoveredByProducer(node, producers)) {
      // Keep continuation work the covering producer does not select.
      return node.continue
        ? elideNode(node.continue, producers)
        : { kind: 'Parallel', nodes: [] };
    }
    if (node.continue) {
      return { ...node, continue: elideNode(node.continue, producers) };
    }
    return node;
  }
  if (node.kind === 'BatchFetch') {
    if (node.continue) {
      return { ...node, continue: elideNode(node.continue, producers) };
    }
    return node;
  }
  if (node.kind === 'Island' || node.kind === 'Subscription') {
    if (node.continue) {
      return { ...node, continue: elideNode(node.continue, producers) };
    }
    return node;
  }
  if (node.kind === 'Condition') {
    return {
      ...node,
      ifClause: node.ifClause ? elideNode(node.ifClause, producers) : undefined,
      elseClause: node.elseClause ? elideNode(node.elseClause, producers) : undefined,
    };
  }
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    const nodes = node.nodes
      .map(c => elideNode(c, producers))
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
