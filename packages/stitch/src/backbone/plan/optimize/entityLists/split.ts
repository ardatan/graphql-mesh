import { getNullableType, isListType } from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { getBatchedMergeEntry, inferMergeArgName } from '../../../mergeEntry.js';
import type { PlanDraftNode, StitchBatchAlias } from '../../../types.js';
import type { PlanCtx } from '../../resolveTo/deps.js';
import { nodeCompletesIdList } from '../foldHelpers.js';
import { completesIdsForBatchAlias } from '../peelMore.js';
import { splitByAskedSelections } from './asked.js';

function canListEntities(subschema: Subschema, typeName: string): boolean {
  const entry = getBatchedMergeEntry(subschema, typeName);
  return entry != null && inferMergeArgName(entry.argsFromKeys) != null;
}

function returnsList(subschema: Subschema, typeName: string): boolean {
  const entry = getBatchedMergeEntry(subschema, typeName)!;
  const schema = subschema.transformedSchema ?? subschema.schema;
  const field = schema.getQueryType()?.getFields()[entry.fieldName];
  return field != null && isListType(getNullableType(field.type));
}

/**
 * Give the paths of a merged entity fetch separate selections again when a
 * failing non-null field of one path could null the entities of another.
 * The parts still travel in one request.
 */
export function splitAskedSelections(node: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  const split = (child: PlanDraftNode) => splitAskedSelections(child, planCtx);
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    return { ...node, nodes: node.nodes.map(split) };
  }
  if (node.kind === 'Condition') {
    return {
      ...node,
      ifClause: node.ifClause && split(node.ifClause),
      elseClause: node.elseClause && split(node.elseClause),
    };
  }
  if (node.kind === 'Island' || node.kind === 'Subscription') {
    return node.continue ? { ...node, continue: split(node.continue) } : node;
  }
  if (node.kind === 'Fetch') {
    if (node.continue) {
      return { ...node, continue: split(node.continue) };
    }
    const { subschema, entityTypeName, flattenPaths } = node;
    if (
      entityTypeName == null ||
      flattenPaths == null ||
      node.rootField != null ||
      node.resolveToWrite != null ||
      node.parentTypeGuard != null ||
      node.ancestorTypeGuards != null ||
      !canListEntities(subschema, entityTypeName)
    ) {
      return node;
    }
    const parts = splitByAskedSelections(
      planCtx,
      subschema,
      entityTypeName,
      flattenPaths,
      node.selectionSet,
    );
    if (parts == null) {
      return node;
    }
    if (node.contextArguments?.length) {
      // Context groups share one request only through a list merge field.
      if (!returnsList(subschema, entityTypeName)) {
        return node;
      }
      return {
        ...node,
        contextParts: {
          parts: parts.map(({ selectionSet }) => ({ selectionSet })),
          partOfPath: flattenPaths.map(path =>
            parts.findIndex(part => part.flattenPaths.includes(path)),
          ),
        },
      };
    }
    const completesIds = nodeCompletesIdList(node);
    return {
      kind: 'BatchFetch',
      id: node.id,
      completesIds: node.completesIds,
      dependsOn: node.dependsOn,
      reuseFrom: node.reuseFrom,
      runIf: node.runIf,
      subschema,
      aliases: parts.map((part, index) => ({
        alias: `_e${index}`,
        entityTypeName,
        selectionSet: part.selectionSet,
        flattenPaths: part.flattenPaths,
        runIf: node.runIf,
        ...(completesIds.length ? { completesIds: completesIds as string[] } : {}),
        ...(node.dependsOn?.length ? { dependsOn: node.dependsOn } : {}),
      })),
    };
  }
  if (node.kind === 'BatchFetch') {
    const next = node.continue ? { ...node, continue: split(node.continue) } : node;
    if (node.resolveToBatch) {
      return next;
    }
    const partsOf = node.aliases.map(alias =>
      alias.contextArguments?.length || !canListEntities(node.subschema, alias.entityTypeName)
        ? undefined
        : splitByAskedSelections(
            planCtx,
            node.subschema,
            alias.entityTypeName,
            alias.flattenPaths,
            alias.selectionSet,
          ),
    );
    if (partsOf.every(parts => parts == null)) {
      return next;
    }
    const aliases: StitchBatchAlias[] = [];
    node.aliases.forEach((alias, index) => {
      const completesIds = completesIdsForBatchAlias(node, index);
      const owned = completesIds.length ? { completesIds: completesIds as string[] } : {};
      for (const part of partsOf[index] ?? [alias]) {
        aliases.push({
          ...alias,
          ...owned,
          alias: `_e${aliases.length}`,
          selectionSet: part.selectionSet,
          flattenPaths: part.flattenPaths,
        });
      }
    });
    return { ...next, aliases };
  }
  return node;
}
