import {
  getNamedType,
  isObjectType,
  Kind,
  OperationTypeNode,
  type DirectiveNode,
  type GraphQLField,
  type GraphQLNamedType,
  type GraphQLSchema,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import { collectExecutableNodes, planHasCondition } from '../../planDependencies.js';
import { entityFetchRequestSelection } from '../../preparePlanDocuments.js';
import type { PlanDraftNode, QueryPlanNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { directivesGateKey } from '../selection/setBasics.js';
import { possibleObjectTypes } from './dependsOnHelpers.js';
import { subschemaObjectId } from './fetchKeys.js';
import { anotherNodeWritesPath, nestedReaderNeedsFetch } from './pathUse.js';
import {
  rootFieldCoversFetch,
  rootProducersOf,
  type FetchNode,
  type RootProducer,
} from './rootCoverage.js';

type PathSeg = string | number;

type CoveredProducer = {
  /** Plan node id that completes this producer (for wait rewrite on elide). */
  id?: string;
  /** Extra completion ids the producer satisfies. */
  completesIds?: readonly string[];
  subId: string;
  /** Schema of the subgraph, when there is one. */
  schema?: GraphQLSchema;
  entityTypeName: string;
  flattenPath: PathSeg[];
  selectionSet: SelectionSetNode;
};

type Covering = ReadonlyArray<CoveredProducer | RootProducer>;
type CoveringOf = (fetch: FetchNode) => Covering | null | undefined;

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

/**
 * What `producer` returns at `path` below its entity. A planned selection can name
 * objects its subgraph does not have, which its document leaves out, so those return
 * nothing.
 */
function selectionAtPath(producer: CoveredProducer, path: PathSeg[]): SelectionSetNode | null {
  let current: SelectionSetNode | null = producer.selectionSet;
  let types = possibleObjectTypes(
    producer.schema?.getType(producer.entityTypeName),
    producer.schema,
  );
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
        if (types.length) {
          const fieldDefs: GraphQLField<unknown, unknown>[] = types.flatMap(
            type => type.getFields()[field.name.value] ?? [],
          );
          if (!fieldDefs.length) {
            return null;
          }
          types = fieldDefs.flatMap(def =>
            possibleObjectTypes(getNamedType(def.type), producer.schema),
          );
        }
        next = field.selectionSet ?? null;
        break;
      }
    }
    current = next;
  }
  return current;
}

/**
 * Producer `have` covers needed fields only when gated producer selections
 * also gate the consumer the same way. A gated producer field must not cover
 * an unconditional consumer need (variable may disable the producer).
 *
 * Single walk with cheap gate fingerprints (no full-tree pre-scan).
 */
function selectionCovers(have: SelectionSetNode, needed: SelectionSetNode): boolean {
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

/** True when the subgraph does not have a selected field, so the request leaves it out. */
function selectsUnknownField(selectionSet: SelectionSetNode, type: GraphQLNamedType): boolean {
  return selectionSet.selections.some(sel => {
    if (sel.kind !== Kind.FIELD || sel.name.value === '__typename' || !isObjectType(type)) {
      return false;
    }
    const fieldDef = type.getFields()[sel.name.value];
    return (
      fieldDef == null ||
      (sel.selectionSet != null &&
        selectsUnknownField(sel.selectionSet, getNamedType(fieldDef.type)))
    );
  });
}

/**
 * True when `producer` requests everything `fetch` requests, for a fetch whose selection
 * names fields its subgraph does not have. Another fetch loads those.
 */
function requestCoversFetch(
  producer: CoveredProducer,
  path: PathSeg[],
  fetch: FetchNode,
  planCtx: PlanCtx,
): boolean {
  const typeName = fetch.entityTypeName!;
  const type = producer.schema?.getType(typeName);
  if (!type || !selectsUnknownField(fetch.selectionSet, type)) {
    return false;
  }
  const requested = entityFetchRequestSelection(
    fetch.subschema,
    producer.selectionSet,
    producer.entityTypeName,
    planCtx,
  );
  const below = selectionAtPath({ ...producer, selectionSet: requested }, path);
  return (
    below != null &&
    selectionCovers(
      below,
      entityFetchRequestSelection(fetch.subschema, fetch.selectionSet, typeName, planCtx),
    )
  );
}

function coveringProducersForFetch(
  fetch: FetchNode,
  entities: readonly CoveredProducer[],
  coveringRoot?: (path: PathSeg[]) => RootProducer | undefined,
  planCtx?: PlanCtx,
): Covering | null {
  if (fetch.entityTypeName == null || fetch.rootField != null || !fetch.flattenPaths?.length) {
    return null;
  }
  const subId = subschemaObjectId(fetch.subschema as object);
  const covering = new Set<CoveredProducer | RootProducer>();
  for (const path of fetch.flattenPaths) {
    let coveredThisPath = false;
    for (const p of entities) {
      if (p.subId !== subId || p.entityTypeName !== fetch.entityTypeName) {
        continue;
      }
      if (!pathPrefixEquals(path, p.flattenPath)) {
        continue;
      }
      const below = path.slice(p.flattenPath.length);
      const tip = selectionAtPath(p, below);
      if (
        tip != null &&
        (selectionCovers(tip, fetch.selectionSet) ||
          (planCtx != null && requestCoversFetch(p, below, fetch, planCtx)))
      ) {
        coveredThisPath = true;
        covering.add(p);
        break;
      }
    }
    if (!coveredThisPath) {
      const root = coveringRoot?.(path);
      if (!root) {
        return null;
      }
      covering.add(root);
    }
  }
  return [...covering];
}

/**
 * Every covered fetch of a query plan. Whether a root field can stand in for a
 * fetch depends on which other fetches stay, so this starts with all candidates
 * dropped and puts back the ones that do not hold up until the rest do.
 */
function coveredQueryFetches(
  nodes: readonly QueryPlanNode[],
  entities: readonly CoveredProducer[],
  planCtx: PlanCtx,
): Map<PlanDraftNode, Covering> {
  const roots = rootProducersOf(nodes);
  const covered = new Map<PlanDraftNode, Covering>();
  const byRoot: Array<{ fetch: FetchNode; path: PathSeg[]; root: RootProducer }> = [];
  for (const fetch of nodes) {
    if (fetch.kind !== 'Fetch') {
      continue;
    }
    const uses: typeof byRoot = [];
    const coveringRoot = (path: PathSeg[]) => {
      const root = roots.find(r => rootFieldCoversFetch(r, fetch, path, planCtx));
      if (root) {
        uses.push({ fetch, path, root });
      }
      return root;
    };
    const covering = coveringProducersForFetch(fetch, entities, coveringRoot, planCtx);
    if (covering != null) {
      covered.set(fetch, covering);
      byRoot.push(...uses);
    }
  }
  let changed = byRoot.length > 0;
  while (changed) {
    changed = false;
    const kept = nodes.filter(node => !covered.has(node));
    for (const { fetch, path, root } of byRoot) {
      if (
        covered.has(fetch) &&
        (anotherNodeWritesPath(kept, root, path) ||
          nestedReaderNeedsFetch(kept, fetch, root, path, planCtx))
      ) {
        covered.delete(fetch);
        changed = true;
      }
    }
  }
  return covered;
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
          schema: node.subschema.transformedSchema,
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
          schema: node.subschema.transformedSchema,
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

function producerWaitIds(producers: Covering): string[] {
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
  covering: Covering,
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
    const add = (id: string): void => {
      if (seen.has(id)) {
        return;
      }
      seen.add(id);
      const reps = replacements.get(id);
      if (reps == null) {
        next.push(id);
        return;
      }
      // A covering fetch can itself be covered, so follow it to one that stays.
      reps.forEach(add);
    };
    deps.forEach(add);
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
    const nodes = node.nodes.map(c => rewriteDependsOn(c, replacements));
    let changed = false;
    for (let i = 0; i < nodes.length; i++) {
      if (nodes[i] !== node.nodes[i]) {
        changed = true;
        break;
      }
    }
    return changed ? { ...node, nodes } : node;
  }
  return node;
}

/**
 * Drop entity Fetches whose parents are already hydrated by an earlier
 * BatchFetch/Fetch selection along a path prefix (nested objects in the
 * producer's response already carry the needed leaves), or by a query root
 * field of the same subgraph that already selects everything they ask for.
 *
 * When a Fetch is elided, dependents that waited only on it are rewritten to
 * wait on the covering producer so stripDependsOnCycles does not orphan them.
 */
export function elideCoveredEntityFetches(node: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  const entities: CoveredProducer[] = [];
  collectProducers(node, entities);
  if (!entities.length) {
    return node;
  }
  let coveringOf: CoveringOf = fetch => coveringProducersForFetch(fetch, entities);
  if (planCtx.operation?.operation === OperationTypeNode.QUERY && !planHasCondition(node)) {
    const nodes: QueryPlanNode[] = [];
    collectExecutableNodes(node, nodes, {});
    const covered = coveredQueryFetches(nodes, entities, planCtx);
    coveringOf = fetch => covered.get(fetch);
  }
  const replacements = new Map<string, string[]>();
  const elided = elideNode(node, coveringOf, replacements);
  return rewriteDependsOn(elided, replacements);
}

function elideNode(
  node: PlanDraftNode,
  coveringOf: CoveringOf,
  replacements: Map<string, string[]>,
): PlanDraftNode {
  if (node.kind === 'Fetch') {
    const covering = coveringOf(node);
    if (covering != null) {
      recordElidedIds(node, covering, replacements);
      // Keep continuation work the covering producer does not select.
      return node.continue
        ? elideNode(node.continue, coveringOf, replacements)
        : { kind: 'Parallel', nodes: [] };
    }
    if (node.continue) {
      return { ...node, continue: elideNode(node.continue, coveringOf, replacements) };
    }
    return node;
  }
  if (node.kind === 'BatchFetch') {
    if (node.continue) {
      return { ...node, continue: elideNode(node.continue, coveringOf, replacements) };
    }
    return node;
  }
  if (node.kind === 'Island' || node.kind === 'Subscription') {
    if (node.continue) {
      return { ...node, continue: elideNode(node.continue, coveringOf, replacements) };
    }
    return node;
  }
  if (node.kind === 'Condition') {
    return {
      ...node,
      ifClause: node.ifClause ? elideNode(node.ifClause, coveringOf, replacements) : undefined,
      elseClause: node.elseClause
        ? elideNode(node.elseClause, coveringOf, replacements)
        : undefined,
    };
  }
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    const nodes = node.nodes
      .map(c => elideNode(c, coveringOf, replacements))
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
