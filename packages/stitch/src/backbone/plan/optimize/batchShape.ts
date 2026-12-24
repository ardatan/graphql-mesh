import {
  getNamedType,
  isAbstractType,
  isInterfaceType,
  isObjectType,
  isUnionType,
  Kind,
  type GraphQLSchema,
  type SelectionSetNode,
} from 'graphql';
import type { StitchingInfo } from '@graphql-tools/delegate';
import type { PlanDraftNode } from '../../types.js';
import { memoNestedPathMergeSafe } from '../planCaches.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { entityBatchKey, entityTypeKey } from './fetchKeys.js';
import type { BatchLoc } from './nodeTypes.js';

export function selectionIsLeafOnly(ss: SelectionSetNode): boolean {
  for (const sel of ss.selections) {
    if (sel.kind !== Kind.FIELD) {
      return false;
    }
    if (sel.name.value === '__typename') {
      continue;
    }
    if (sel.selectionSet?.selections.length) {
      return false;
    }
  }
  return true;
}

/** True when any @skip/@include appears in this selection tree. */
export function selectionHasSkipInclude(ss: SelectionSetNode): boolean {
  for (const sel of ss.selections) {
    if (sel.kind === Kind.FIELD || sel.kind === Kind.INLINE_FRAGMENT) {
      if (sel.directives?.some(d => d.name.value === 'skip' || d.name.value === 'include')) {
        return true;
      }
      if (sel.selectionSet && selectionHasSkipInclude(sel.selectionSet)) {
        return true;
      }
    } else if (sel.kind === Kind.FRAGMENT_SPREAD) {
      if (sel.directives?.some(d => d.name.value === 'skip' || d.name.value === 'include')) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Key-bearing merged type (real `_entities` target). Value objects that only
 * carry `@join__type` without keys (SubscriptionPlan, ProductAttribute) are
 * not entity boundaries for multi-path absorb.
 */
export function isKeyBearingMergedType(
  typeName: string,
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
): boolean {
  const hasKeys = (name: string): boolean => {
    const info = stitchingInfo.mergedTypes[name];
    if (!info) {
      return false;
    }
    for (const ss of info.selectionSets.values()) {
      if (ss.selections.some(s => s.kind === Kind.FIELD && s.name.value !== '__typename')) {
        return true;
      }
    }
    return false;
  };
  if (hasKeys(typeName)) {
    return true;
  }
  const t = schema.getType(typeName);
  if (t && isAbstractType(t)) {
    return schema.getPossibleTypes(t).some(pt => hasKeys(pt.name));
  }
  return false;
}

/**
 * True when `ss` under `parentTypeName` nests a field whose return type is a
 * key-bearing merged entity (or abstract over one). Path-relative deep trees
 * (many-plans `n2 { n0 { n3 { f4 } } }`) hit this; federation selections like
 * `attributes { name }` / `plans { code }` (non-key value objects) do not.
 */
export function selectionNavigatesMergedEntity(
  ss: SelectionSetNode,
  parentTypeName: string,
  stitchingInfo: StitchingInfo,
  schema: GraphQLSchema,
): boolean {
  const parent = schema.getType(parentTypeName);
  // Unions: walk `... on Member` via INLINE_FRAGMENT (no getFields on the union).
  if (!parent || (!isObjectType(parent) && !isInterfaceType(parent) && !isUnionType(parent))) {
    return false;
  }
  for (const sel of ss.selections) {
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      const cond = sel.typeCondition?.name.value ?? parentTypeName;
      if (selectionNavigatesMergedEntity(sel.selectionSet, cond, stitchingInfo, schema)) {
        return true;
      }
      continue;
    }
    if (sel.kind !== Kind.FIELD || !sel.selectionSet?.selections.length) {
      continue;
    }
    if (sel.name.value === '__typename') {
      continue;
    }
    if (isUnionType(parent)) {
      // Unions have no fields — only fragments navigate; keep walking under parent.
      if (selectionNavigatesMergedEntity(sel.selectionSet, parentTypeName, stitchingInfo, schema)) {
        return true;
      }
      continue;
    }
    const field = parent.getFields()[sel.name.value];
    if (!field) {
      // Unknown on this parent — still walk nested under same parent name.
      if (selectionNavigatesMergedEntity(sel.selectionSet, parentTypeName, stitchingInfo, schema)) {
        return true;
      }
      continue;
    }
    const named = getNamedType(field.type);
    if (isKeyBearingMergedType(named.name, schema, stitchingInfo)) {
      return true;
    }
    if (
      (isObjectType(named) || isInterfaceType(named) || isUnionType(named)) &&
      selectionNavigatesMergedEntity(sel.selectionSet, named.name, stitchingInfo, schema)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Multi-path absorb/batch across nested or unequal-depth flatten paths is safe
 * when the shared selection is leaf-only, or entity-absolute (no nested merged
 * entity boundaries). Path-relative deep entity trees must stay split.
 */
export function selectionSafeForNestedPathMerge(
  node: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  stitchingInfo: StitchingInfo,
  planCtx: PlanCtx,
): boolean {
  return memoNestedPathMergeSafe(planCtx, node, () => {
    if (selectionIsLeafOnly(node.selectionSet)) {
      return true;
    }
    const schema = planCtx.schema;
    const typeName = node.entityTypeName;
    if (!typeName) {
      return false;
    }
    return !selectionNavigatesMergedEntity(node.selectionSet, typeName, stitchingInfo, schema);
  });
}

/**
 * True when `typeName` has a key-bearing field that returns itself (or an
 * abstract covering itself) — many-plans Node. Cross-wave type-union sink is
 * unsafe for those graphs.
 */
export function entityTypeIsSelfRecursive(
  typeName: string,
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
): boolean {
  const t = schema.getType(typeName);
  if (!t || (!isObjectType(t) && !isInterfaceType(t))) {
    return false;
  }
  for (const field of Object.values(t.getFields())) {
    const named = getNamedType(field.type);
    // Same type name only (Node.n0: Node). Do not treat BundleProduct.bundleItems:
    // Product as self-recursive just because BundleProduct is a Product possible.
    if (named.name === typeName && isKeyBearingMergedType(named.name, schema, stitchingInfo)) {
      return true;
    }
  }
  return false;
}

export function collectBatchLocs(seqs: PlanDraftNode[][]): BatchLoc[] {
  const locs: BatchLoc[] = [];
  for (let si = 0; si < seqs.length; si++) {
    const seq = seqs[si]!;
    for (let pos = 0; pos < seq.length; pos++) {
      const n = seq[pos]!;
      if (n.kind === 'Fetch') {
        if (entityTypeKey(n) || entityBatchKey(n)) {
          locs.push({ seqIdx: si, pos, fetch: n });
        }
      } else if (n.kind === 'Parallel') {
        for (let pi = 0; pi < n.nodes.length; pi++) {
          const c = n.nodes[pi]!;
          if (c.kind === 'Fetch' && (entityTypeKey(c) || entityBatchKey(c))) {
            locs.push({
              seqIdx: si,
              pos,
              parallelIdx: pi,
              fetch: c,
            });
          }
        }
      }
    }
  }
  return locs;
}

/** Remove a batched Fetch from its sequence, returning { prefix, suffix }. */
export function splitSeqAroundLoc(
  seq: PlanDraftNode[],
  loc: BatchLoc,
): { prefix: PlanDraftNode[]; suffix: PlanDraftNode[] } {
  const pos = loc.pos;
  if (loc.parallelIdx == null) {
    return {
      prefix: seq.slice(0, pos),
      suffix: seq.slice(pos + 1),
    };
  }
  const par = seq[pos]!;
  if (par.kind !== 'Parallel') {
    return { prefix: seq.slice(0, pos), suffix: seq.slice(pos + 1) };
  }
  const remaining = par.nodes.filter((_, i) => i !== loc.parallelIdx);
  const prefix = seq.slice(0, pos);
  const suffix = seq.slice(pos + 1);
  if (remaining.length === 1) {
    return {
      prefix: [...prefix, remaining[0]!],
      suffix,
    };
  }
  if (remaining.length > 1) {
    return {
      prefix: [...prefix, { kind: 'Parallel', nodes: remaining }],
      suffix,
    };
  }
  return { prefix, suffix };
}
