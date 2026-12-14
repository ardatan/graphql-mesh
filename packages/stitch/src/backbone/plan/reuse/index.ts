import { Kind, type SelectionSetNode } from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { ENTITY_REUSE_ALL_TOP_KEYS, entityReuseIndexKey } from '../../execute/entityReuse.js';
import type { EntityReusePlanIndex } from '../../execute/entityReuse.js';
import type { QueryPlanBuildNode } from '../../types.js';

export type { EntityReusePlanHint, EntityReusePlanIndex } from '../../execute/entityReuse.js';

function collectTopLevelResponseKeys(selectionSet: SelectionSetNode, into: Set<string>): void {
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FIELD) {
      if (selection.name.value === '__typename') {
        continue;
      }
      into.add(selection.alias?.value ?? selection.name.value);
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      collectTopLevelResponseKeys(selection.selectionSet, into);
    } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
      into.add(ENTITY_REUSE_ALL_TOP_KEYS);
    }
  }
}

/**
 * Walk the stitch plan and record entity Fetch/BatchFetch consumers so
 * remember/seed can skip work when no later node can reuse a representation,
 * and lean-snapshot only the top-level keys those nodes select.
 * Condition both branches are visited.
 */
export function buildEntityReusePlanIndex(root: QueryPlanBuildNode): EntityReusePlanIndex {
  const index: EntityReusePlanIndex = new Map();
  const add = (
    subschema: Subschema,
    entityTypeName: string,
    selectionSet: SelectionSetNode,
  ): void => {
    const key = entityReuseIndexKey(subschema, entityTypeName);
    let hint = index.get(key);
    if (!hint) {
      hint = { entityNodeCount: 0, topKeys: new Set() };
      index.set(key, hint);
    }
    hint.entityNodeCount++;
    collectTopLevelResponseKeys(selectionSet, hint.topKeys);
  };
  const visit = (node: QueryPlanBuildNode): void => {
    if (node.kind === 'FetchNode') {
      if (node.entityTypeName) {
        add(node.subschema, node.entityTypeName, node.selectionSet);
        if (node.prefetchDependsOn?.length && node.prefetchFlattenPaths?.length) {
          add(node.subschema, node.entityTypeName, node.selectionSet);
        }
      }
      if (node.continue) {
        visit(node.continue);
      }
      return;
    }
    if (node.kind === 'BatchFetchNode') {
      for (const alias of node.aliases) {
        add(node.subschema, alias.entityTypeName, alias.selectionSet);
      }
      if (node.continue) {
        visit(node.continue);
      }
      return;
    }
    if (node.kind === 'IslandNode' || node.kind === 'SubscriptionNode') {
      if (node.continue) {
        visit(node.continue);
      }
      return;
    }
    if (node.kind === 'ConditionNode') {
      if (node.ifClause) {
        visit(node.ifClause);
      }
      if (node.elseClause) {
        visit(node.elseClause);
      }
      return;
    }
    if (node.kind === 'Sequence' || node.kind === 'Parallel') {
      for (const child of node.nodes) {
        visit(child);
      }
    }
  };
  visit(root);
  return index;
}
