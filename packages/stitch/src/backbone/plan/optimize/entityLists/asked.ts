import { isAbstractType, Kind, type SelectionNode, type SelectionSetNode } from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import type { PathSegment, PlanDraftNode } from '../../../types.js';
import { planCachesOf } from '../../planCaches.js';
import type { PlanCtx } from '../../resolveTo/deps.js';
import { mergeKeyNamesFromSelection } from '../../selection/mergeKeys.js';
import {
  directivesIdentity,
  fieldResponseKey,
  selectionSetKey,
  subschemaIdentityKey,
} from '../fetchKeys.js';
import { forEachExecutableFetchOccurrence } from '../fetchWalk.js';
import { unionSelectionSets } from '../requiresMore.js';
import { NonNullSharing, possibleTypeNames } from './nonNull.js';

/** What each path asked one subgraph for before fetches were merged, by entity type. */
export type AskedSelections = Map<string, Map<string, SelectionSetNode>>;

export type SelectionPart = { flattenPaths: PathSegment[][]; selectionSet: SelectionSetNode };

const NO_KEPT: ReadonlySet<string> = new Set();

function pathKey(subschema: Subschema, path: readonly PathSegment[]): string {
  return `${subschemaIdentityKey(subschema)}|${path.join('\0')}`;
}

function addAsked(
  asked: AskedSelections,
  subschema: Subschema,
  typeName: string,
  path: readonly PathSegment[],
  selectionSet: SelectionSetNode,
): void {
  const key = pathKey(subschema, path);
  let byType = asked.get(key);
  if (byType == null) {
    byType = new Map();
    asked.set(key, byType);
  }
  const known = byType.get(typeName);
  byType.set(typeName, known == null ? selectionSet : unionSelectionSets(known, selectionSet));
}

/** Remember the selection of every entity fetch before merges join them. */
export function recordAskedSelections(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  const asked: AskedSelections = new Map();
  forEachExecutableFetchOccurrence(root, occurrence => {
    if (occurrence.kind !== 'Fetch') {
      return;
    }
    const { subschema, entityTypeName, rootField, flattenPaths, selectionSet } = occurrence.node;
    if (entityTypeName == null || rootField != null) {
      return;
    }
    for (const path of flattenPaths ?? []) {
      addAsked(asked, subschema, entityTypeName, path, selectionSet);
    }
  });
  planCachesOf(planCtx).askedSelections = asked;
  return root;
}

/**
 * What `path` asked for as `typeName`. A fetch of an abstract type can also
 * carry the selections of its narrower types as inline fragments.
 */
function askedAt(
  asked: AskedSelections,
  subschema: Subschema,
  typeName: string,
  path: readonly PathSegment[],
): SelectionSetNode | undefined {
  const byType = asked.get(pathKey(subschema, path));
  let selectionSet = byType?.get(typeName);
  if (byType == null || selectionSet == null || byType.size < 2) {
    return selectionSet;
  }
  const schema = subschema.transformedSchema ?? subschema.schema;
  if (!isAbstractType(schema.getType(typeName))) {
    return selectionSet;
  }
  const covered = possibleTypeNames(schema, typeName);
  for (const [other, otherSelection] of byType) {
    if (
      other !== typeName &&
      possibleTypeNames(schema, other).every(name => covered.includes(name))
    ) {
      selectionSet = unionSelectionSets(selectionSet, {
        kind: Kind.SELECTION_SET,
        selections: [
          {
            kind: Kind.INLINE_FRAGMENT,
            typeCondition: { kind: Kind.NAMED_TYPE, name: { kind: Kind.NAME, value: other } },
            selectionSet: otherSelection,
          },
        ],
      });
    }
  }
  return selectionSet;
}

/**
 * Keep `needed` at `path` below the entity fetch at `base`, because a later
 * fetch that asked for it was dropped in favor of that entity fetch.
 */
export function keepCoveredSelection(
  planCtx: PlanCtx,
  subschema: Subschema,
  typeName: string,
  base: readonly PathSegment[],
  producer: SelectionSetNode,
  path: readonly PathSegment[],
  needed: SelectionSetNode,
): void {
  const asked = planCachesOf(planCtx).askedSelections;
  if (asked?.get(pathKey(subschema, base))?.has(typeName)) {
    const below = alongPath(producer, path.slice(base.length), needed);
    addAsked(asked, subschema, typeName, base, below);
  }
}

/** The fields of `selectionSet` that lead to `path`, ending in `needed`. */
function alongPath(
  selectionSet: SelectionSetNode,
  path: readonly PathSegment[],
  needed: SelectionSetNode,
): SelectionSetNode {
  const [head, ...rest] = path;
  if (head === undefined) {
    return needed;
  }
  if (typeof head === 'number') {
    return alongPath(selectionSet, rest, needed);
  }
  const selections: SelectionNode[] = [];
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      const inner = alongPath(selection.selectionSet, path, needed);
      if (inner.selections.length) {
        selections.push({ ...selection, selectionSet: inner });
      }
    } else if (
      selection.kind === Kind.FIELD &&
      selection.selectionSet != null &&
      fieldResponseKey(selection) === head
    ) {
      const inner = alongPath(selection.selectionSet, rest, needed);
      if (inner.selections.length) {
        selections.push({ ...selection, selectionSet: inner });
      }
    }
  }
  return { kind: Kind.SELECTION_SET, selections };
}

function selectionKey(selection: SelectionNode): string {
  const gate = directivesIdentity(selection.directives);
  if (selection.kind === Kind.FIELD) {
    return `f:${fieldResponseKey(selection)}${gate}`;
  }
  if (selection.kind === Kind.INLINE_FRAGMENT) {
    return `i:${selection.typeCondition?.name.value ?? ''}${gate}`;
  }
  return `s:${selection.name.value}${gate}`;
}

function groupByKey(selections: readonly SelectionNode[]): Map<string, SelectionNode[]> {
  const groups = new Map<string, SelectionNode[]>();
  for (const selection of selections) {
    const key = selectionKey(selection);
    const group = groups.get(key);
    if (group == null) {
      groups.set(key, [selection]);
    } else {
      group.push(selection);
    }
  }
  return groups;
}

function childrenOf(selections: readonly SelectionNode[]): SelectionNode[] {
  return selections.flatMap(selection =>
    selection.kind === Kind.FRAGMENT_SPREAD ? [] : (selection.selectionSet?.selections ?? []),
  );
}

/**
 * The part of a merged selection that `own` asked for. Fields that `all` did
 * not ask for were added by the planner and stay in every part, as do the
 * merge keys in `kept`.
 */
function limitToAsked(
  selectionSet: SelectionSetNode,
  own: readonly SelectionNode[],
  all: readonly SelectionNode[],
  kept: ReadonlySet<string>,
): SelectionSetNode {
  const mineByKey = groupByKey(own);
  const askedByKey = groupByKey(all);
  const selections: SelectionNode[] = [];
  for (const selection of selectionSet.selections) {
    const key = selectionKey(selection);
    const asked = askedByKey.get(key);
    if (asked == null) {
      selections.push(selection);
      continue;
    }
    const mine = mineByKey.get(key);
    if (mine == null) {
      if (selection.kind === Kind.FIELD && kept.has(selection.name.value)) {
        selections.push(selection);
      }
      continue;
    }
    if (selection.kind !== Kind.FRAGMENT_SPREAD && selection.selectionSet != null) {
      const inner = limitToAsked(
        selection.selectionSet,
        childrenOf(mine),
        childrenOf(asked),
        selection.kind === Kind.INLINE_FRAGMENT ? kept : NO_KEPT,
      );
      if (inner.selections.length) {
        selections.push({ ...selection, selectionSet: inner });
      }
      continue;
    }
    selections.push(selection);
  }
  return { kind: Kind.SELECTION_SET, selections };
}

function keptFieldNames(planCtx: PlanCtx, subschema: Subschema, typeName: string): Set<string> {
  const kept = new Set(['__typename']);
  const schema = subschema.transformedSchema ?? subschema.schema;
  for (const name of new Set([typeName, ...possibleTypeNames(schema, typeName)])) {
    const merged = planCtx.stitchingInfo.mergedTypes[name];
    const keySets = [
      ...(merged?.selectionSets.values() ?? []),
      ...[...(merged?.entryPointSelectionSets?.values() ?? [])].flat(),
    ];
    for (const keys of keySets) {
      for (const key of mergeKeyNamesFromSelection(keys)) {
        kept.add(key);
      }
    }
  }
  return kept;
}

/**
 * Split a merged entity fetch into parts whose paths can share one entity list.
 * Returns undefined when all paths can share.
 */
export function splitByAskedSelections(
  planCtx: PlanCtx,
  subschema: Subschema,
  entityTypeName: string,
  flattenPaths: readonly PathSegment[][],
  selectionSet: SelectionSetNode,
): SelectionPart[] | undefined {
  const asked = planCachesOf(planCtx).askedSelections;
  if (asked == null || flattenPaths.length < 2) {
    return undefined;
  }
  const perPath: SelectionSetNode[] = [];
  for (const path of flattenPaths) {
    const own = askedAt(asked, subschema, entityTypeName, path);
    if (own == null) {
      return undefined;
    }
    perPath.push(own);
  }
  const kept = keptFieldNames(planCtx, subschema, entityTypeName);
  const all = perPath.flatMap(own => own.selections);
  const bySelection = new Map<string, SelectionPart>();
  for (const [index, path] of flattenPaths.entries()) {
    const limited = limitToAsked(selectionSet, perPath[index]!.selections, all, kept);
    if (!limited.selections.length) {
      return undefined;
    }
    const key = selectionSetKey(limited);
    const part = bySelection.get(key);
    if (part == null) {
      bySelection.set(key, { flattenPaths: [path], selectionSet: limited });
    } else {
      part.flattenPaths.push(path);
    }
  }
  if (bySelection.size < 2) {
    return undefined;
  }
  const sharing = new NonNullSharing(
    subschema.transformedSchema ?? subschema.schema,
    planCtx.stitchingInfo,
    subschema,
  );
  const parts: SelectionPart[] = [];
  for (const candidate of bySelection.values()) {
    const host = parts.find(
      part =>
        !sharing.conflicts(
          { entityTypeName, selectionSet: part.selectionSet },
          { entityTypeName, selectionSet: candidate.selectionSet },
        ),
    );
    if (host == null) {
      parts.push(candidate);
    } else {
      host.flattenPaths.push(...candidate.flattenPaths);
      host.selectionSet = unionSelectionSets(host.selectionSet, candidate.selectionSet);
    }
  }
  return parts.length > 1 ? parts : undefined;
}
