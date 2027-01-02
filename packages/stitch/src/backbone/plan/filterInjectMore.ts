import {
  Kind,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLSchema,
  type SelectionNode,
} from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import type { PlanDraftNode } from '../types.js';
import {
  filterSelectionTreeForSubschema,
  selectionFullyLocalOnSubschema,
} from './depsExpandMore.js';
import { mergeFieldNodes } from './selection/mergeFieldNodes.js';
import { ensureTypename, selectionSetOf } from './selection/setBasics.js';

/**
 * When a nested field is only reachable by re-fetching the parent entity on
 * another subgraph (parent-entity-call), emit that entity Fetch directly.
 */
export function planParentEntityNestedNode(
  stitchingInfo: StitchingInfo,
  entityTypeName: string,
  sourceSubschema: Subschema,
  fieldNode: FieldNode,
  flattenPath: Array<string | number>,
  fragments: Record<string, FragmentDefinitionNode>,
): PlanDraftNode | null {
  if (!stitchingInfo.mergedTypes[entityTypeName]) {
    return null;
  }
  for (const target of stitchingInfo.subschemaMap.values()) {
    if (target === sourceSubschema) {
      continue;
    }
    if (
      target.transformedSchema.getType(entityTypeName) == null &&
      target.schema.getType(entityTypeName) == null
    ) {
      continue;
    }
    // Require the full nested path (category.details.products) to be local -
    // typename stubs from partition must not count as a match (B vs C).
    if (!selectionFullyLocalOnSubschema(target, entityTypeName, fieldNode, fragments)) {
      continue;
    }
    return {
      kind: 'Fetch',
      subschema: target,
      entityTypeName,
      selectionSet: ensureTypename(selectionSetOf([fieldNode])),
      flattenPaths: [flattenPath],
    };
  }
  return null;
}

/**
 * Object keys (`depot { code }`) an entity Fetch needs on a field the client
 * selects with other sub-fields (`depot { zone }`). Leaf keys are added with the
 * other merge keys; these share the client field, so they are merged into it.
 */
export function objectKeysOnClientField(
  stitchingInfo: StitchingInfo,
  entityTypeName: string,
  target: Subschema,
  fieldName: string,
): FieldNode[] {
  const mergedTypeInfo = stitchingInfo.mergedTypes[entityTypeName];
  return [
    mergedTypeInfo?.selectionSets.get(target),
    ...(mergedTypeInfo?.entryPointSelectionSets?.get(target) ?? []),
  ].flatMap(keys =>
    (keys?.selections ?? []).filter(
      (key): key is FieldNode =>
        key.kind === Kind.FIELD && key.selectionSet != null && key.name.value === fieldName,
    ),
  );
}

/** Strip bridge selections to fields the Fetch's subschema can actually query. */
export function filterBridgesForRootFetch(
  node: PlanDraftNode,
  bridges: readonly SelectionNode[],
  stitchingInfo: StitchingInfo,
  gatewaySchema: GraphQLSchema,
  parentTypeName: string,
): SelectionNode[] {
  if (node.kind !== 'Fetch' || !node.rootField) {
    return [];
  }
  const kept: SelectionNode[] = [];
  for (const bridge of bridges) {
    const filtered = filterSelectionTreeForSubschema(
      node.subschema,
      parentTypeName,
      bridge,
      stitchingInfo,
      gatewaySchema,
    );
    if (filtered) {
      kept.push(filtered);
    }
  }
  return kept;
}

/** Add selections (e.g. requires bridges) into every root Fetch of a plan node. */
export function injectSelectionsIntoRootFetches(
  node: PlanDraftNode,
  extra: readonly SelectionNode[],
  /**
   * When set, each Fetch only receives the subset of `extra` valid on its
   * subschema (nested key fields like Product.pid on PRODUCTS are dropped).
   */
  filterCtx?: {
    stitchingInfo: StitchingInfo;
    gatewaySchema: GraphQLSchema;
    parentTypeName: string;
  },
): PlanDraftNode {
  if (node.kind === 'Fetch' && node.rootField) {
    const toInject = filterCtx
      ? filterBridgesForRootFetch(
          node,
          extra,
          filterCtx.stitchingInfo,
          filterCtx.gatewaySchema,
          filterCtx.parentTypeName,
        )
      : extra;
    if (!toInject.length) {
      return node;
    }
    const existing = [...(node.rootField.selectionSet?.selections ?? [])];
    const indexByKey = new Map<string, number>();
    for (let i = 0; i < existing.length; i++) {
      const s = existing[i]!;
      if (s.kind === Kind.FIELD) {
        indexByKey.set(s.alias?.value ?? s.name.value, i);
      }
    }
    let changed = false;
    for (const extraSel of toInject) {
      if (extraSel.kind !== Kind.FIELD) {
        existing.push(extraSel);
        changed = true;
        continue;
      }
      const key = extraSel.alias?.value ?? extraSel.name.value;
      const idx = indexByKey.get(key);
      if (idx != null) {
        const prev = existing[idx] as FieldNode;
        const merged = mergeFieldNodes(prev, extraSel);
        if (merged !== prev) {
          existing[idx] = merged;
          changed = true;
        }
      } else {
        indexByKey.set(key, existing.length);
        existing.push(extraSel);
        changed = true;
      }
    }
    if (!changed) {
      return node;
    }
    const selectionSet = selectionSetOf(existing);
    return {
      ...node,
      selectionSet,
      rootField: { ...node.rootField, selectionSet },
    };
  }
  if (node.kind === 'Parallel' || node.kind === 'Sequence') {
    return {
      ...node,
      nodes: node.nodes.map(n => injectSelectionsIntoRootFetches(n, extra, filterCtx)),
    };
  }
  return node;
}
