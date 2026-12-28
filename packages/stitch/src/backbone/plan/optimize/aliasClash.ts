import {
  doTypesOverlap,
  isCompositeType,
  Kind,
  type FieldNode,
  type GraphQLCompositeType,
  type SelectionNode,
} from 'graphql';
import {
  buildBatchedMergeDocument,
  getBatchedMergeEntry,
  inferMergeArgName,
} from '../../mergeEntry.js';
import { entityFetchRequestSelection } from '../../preparePlanDocuments.js';
import type { PathSegment, PlanDraftNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { fieldsWithResponseKey } from './dependsOnHelpers.js';
import { fetchFlattenPaths } from './paths.js';

type FetchNode = Extract<PlanDraftNode, { kind: 'Fetch' }>;

/**
 * One request for several paths writes every field to all of them. That is wrong when the
 * operation uses the same alias for another field there, as in
 * `part { x: qty } topPart { qty x: cost }`.
 */
export function overwritesAliasAtOtherPath(
  fetches: readonly FetchNode[],
  planCtx: PlanCtx,
  onAnyType = false,
): boolean {
  return aliasClashes(fetches, planCtx, onAnyType).length > 0;
}

interface Clash {
  from: FetchNode;
  to: FetchNode;
  key: string;
}

function aliasClashes(
  fetches: readonly FetchNode[],
  { operation, fragments, schema }: PlanCtx,
  onAnyType = false,
): Clash[] {
  const clashes: Clash[] = [];
  for (const fetch of fetches) {
    const aliased = fetch.selectionSet.selections.filter(
      (field): field is FieldNode & { alias: object } =>
        field.kind === Kind.FIELD && field.alias != null && field.alias.value !== field.name.value,
    );
    if (!aliased.length) {
      continue;
    }
    const own = new Set(fetchFlattenPaths(fetch).map(pathKey));
    const type = fetch.entityTypeName ? schema?.getType(fetch.entityTypeName) : undefined;
    for (const other of fetches) {
      if (other.entityTypeName !== fetch.entityTypeName) {
        continue;
      }
      for (const path of fetchFlattenPaths(other)) {
        if (own.has(pathKey(path))) {
          continue;
        }
        let selections = operation.selectionSet.selections;
        for (const segment of path) {
          if (typeof segment === 'string') {
            selections = fieldsWithResponseKey(selections, segment, fragments).flatMap(
              field => field.selectionSet?.selections ?? [],
            );
          }
        }
        const onType =
          !onAnyType && isCompositeType(type) ? selectionsOn(selections, type) : selections;
        for (const field of aliased) {
          if (
            fieldsWithResponseKey(onType, field.alias.value, fragments).some(
              used => used.name.value !== field.name.value,
            )
          ) {
            clashes.push({ from: fetch, to: other, key: field.alias.value });
          }
        }
      }
    }
  }
  return clashes;

  /** Leaves out fragments for other types: `... on Gear { x: qty }` does not apply to `Tool`. */
  function selectionsOn(
    selections: readonly SelectionNode[],
    type: GraphQLCompositeType,
  ): SelectionNode[] {
    return selections.flatMap((sel): SelectionNode[] => {
      if (sel.kind === Kind.FIELD) {
        return [sel];
      }
      const fragment = sel.kind === Kind.INLINE_FRAGMENT ? sel : fragments[sel.name.value];
      if (!fragment) {
        return [];
      }
      const on = fragment.typeCondition ? schema.getType(fragment.typeCondition.name.value) : type;
      return isCompositeType(on) && doTypesOverlap(schema, on, type)
        ? selectionsOn(fragment.selectionSet.selections, type)
        : [];
    });
  }
}

/**
 * True when `collapsed` writes an alias over another field. A BatchFetch keeps such fields
 * apart in its document when both sides select the alias with different types.
 */
export function collapsedOverwritesAlias(collapsed: PlanDraftNode, planCtx: PlanCtx): boolean {
  if (collapsed.kind === 'Parallel') {
    return collapsed.nodes.some(node => collapsedOverwritesAlias(node, planCtx));
  }
  if (collapsed.kind !== 'BatchFetch') {
    return false;
  }
  const fetches: FetchNode[] = collapsed.aliases.map(alias => ({
    kind: 'Fetch',
    subschema: collapsed.subschema,
    entityTypeName: alias.entityTypeName,
    selectionSet: alias.selectionSet,
    flattenPaths: alias.flattenPaths,
  }));
  const clashes = aliasClashes(fetches, planCtx);
  if (!clashes.length) {
    return false;
  }
  const { aliases } = collapsed;
  const oneRequest =
    aliases.some(alias => alias.entityTypeName !== aliases[0]!.entityTypeName) ||
    aliases.every(alias =>
      alias.selectionSet.selections.every(
        sel =>
          sel.kind === Kind.FIELD &&
          (sel.name.value === '__typename' || (!sel.selectionSet && !sel.arguments?.length)),
      ),
    );
  if (!oneRequest) {
    return true;
  }
  const entries = fetches.map(fetch =>
    getBatchedMergeEntry(collapsed.subschema, fetch.entityTypeName!),
  );
  const entry = entries[0];
  const arg = entry && inferMergeArgName(entry.argsFromKeys);
  if (
    !entry ||
    !arg ||
    !collapsed.subschema.schema ||
    entries.some(
      e => !e || e.fieldName !== entry.fieldName || inferMergeArgName(e.argsFromKeys) !== arg,
    )
  ) {
    return true;
  }
  const restores = buildBatchedMergeDocument(
    collapsed.subschema.schema,
    entry,
    collapsed.aliases.map(alias => ({
      ...alias,
      selectionSet: entityFetchRequestSelection(
        collapsed.subschema,
        alias.selectionSet,
        alias.entityTypeName,
        planCtx,
      ),
    })),
    planCtx.operation.name,
    planCtx.operation,
  )?.fieldAliasRestores;
  const isolated = (fetch: FetchNode, key: string) =>
    Object.values(restores?.[fetches.indexOf(fetch)]?.renames ?? {}).includes(key);
  return clashes.some(({ from, to, key }) => !isolated(from, key) || !isolated(to, key));
}

function pathKey(path: readonly PathSegment[]): string {
  return path.join('\0');
}
