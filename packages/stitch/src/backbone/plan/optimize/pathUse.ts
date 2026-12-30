import { Kind, type SelectionSetNode } from 'graphql';
import type { PathSegment, QueryPlanNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { mergeKeyNamesFromSelection } from '../selection/mergeKeys.js';
import {
  entityFetchSelectsKey,
  responseKeyOf,
  rootFieldSelectsKey,
  rootFieldsOf,
  type FetchNode,
  type RootProducer,
} from './rootCoverage.js';

function selectionReaches(selectionSet: SelectionSetNode, path: readonly PathSegment[]): boolean {
  const [head, ...rest] = path;
  return selectionSet.selections.some(sel => {
    if (sel.kind === Kind.FRAGMENT_SPREAD) {
      return true;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      return selectionReaches(sel.selectionSet, path);
    }
    return (
      responseKeyOf(sel) === head &&
      (!rest.length || (sel.selectionSet != null && selectionReaches(sel.selectionSet, rest)))
    );
  });
}

/** Whether objects written at `base` with `selectionSet` can put an object at `path`. */
export function writesObjectAt(
  path: readonly PathSegment[],
  base: readonly PathSegment[],
  selectionSet: SelectionSetNode | undefined,
): boolean {
  if (base.length > path.length || base.some((segment, i) => segment !== path[i])) {
    return false;
  }
  return (
    base.length === path.length ||
    selectionSet == null ||
    selectionReaches(selectionSet, path.slice(base.length))
  );
}

/**
 * True when a node other than `root` can also put objects at `path`. Those
 * objects can be missing fields that only `root` selected.
 */
export function anotherNodeWritesPath(
  nodes: readonly QueryPlanNode[],
  root: RootProducer,
  path: readonly PathSegment[],
): boolean {
  const underParents = (parents: PathSegment[][] | undefined, responseKey: string): boolean =>
    (parents?.length ? parents : [[]]).some(parent =>
      writesObjectAt(path, [...parent, responseKey], undefined),
    );
  // An entity fetch fills objects at its own paths. It only creates nested ones.
  const entityWrites = (paths: PathSegment[][] | undefined, selectionSet: SelectionSetNode) =>
    (paths ?? []).some(
      base => base.length < path.length && writesObjectAt(path, base, selectionSet),
    );
  return nodes.some(node => {
    if (node.kind === 'Island') {
      return underParents(node.flattenPaths, responseKeyOf(node.fieldNode));
    }
    if (node.kind === 'BatchFetch') {
      const { resolveToBatch } = node;
      return node.aliases.some(alias =>
        resolveToBatch
          ? underParents(alias.flattenPaths, resolveToBatch.responseKey)
          : entityWrites(alias.flattenPaths, alias.selectionSet),
      );
    }
    if (node.resolveToWrite) {
      return underParents(node.flattenPaths, node.resolveToWrite.responseKey);
    }
    if (node.rootField) {
      return rootFieldsOf(node).some(
        field =>
          field !== root.field && writesObjectAt(path, [responseKeyOf(field)], field.selectionSet),
      );
    }
    return entityWrites(node.flattenPaths, node.selectionSet);
  });
}

type EntityRead = {
  entityTypeName: string;
  paths: PathSegment[][];
  selectionSet: SelectionSetNode;
};

/** The entities a node loads by merge key. Undefined when it reads its parent another way. */
function entityReadsOf(node: QueryPlanNode): EntityRead[] | undefined {
  if (node.kind === 'BatchFetch') {
    return node.resolveToBatch
      ? undefined
      : node.aliases.map(({ entityTypeName, flattenPaths, selectionSet }) => ({
          entityTypeName,
          paths: flattenPaths,
          selectionSet,
        }));
  }
  if (node.kind === 'Island' || node.resolveToWrite) {
    return undefined;
  }
  return node.entityTypeName != null
    ? [
        {
          entityTypeName: node.entityTypeName,
          paths: node.flattenPaths ?? [],
          selectionSet: node.selectionSet,
        },
      ]
    : [];
}

function samePath(a: readonly PathSegment[], b: readonly PathSegment[]): boolean {
  return a.length === b.length && a.every((segment, i) => segment === b[i]);
}

/**
 * True when `fetch` writes nested objects under `path` that one of `nodes` reads,
 * and nothing else gives that node the merge keys it needs there. `fetch` can
 * hide that, so without it the node would report the missing keys as an error.
 */
export function nestedReaderNeedsFetch(
  nodes: readonly QueryPlanNode[],
  fetch: FetchNode,
  root: RootProducer,
  path: readonly PathSegment[],
  planCtx: PlanCtx,
): boolean {
  const writes = (readPath: PathSegment[]): boolean =>
    readPath.length > path.length && writesObjectAt(readPath, path, fetch.selectionSet);

  const earlierNodeSelectsKey = (
    reader: QueryPlanNode,
    typeName: string,
    readPath: PathSegment[],
    key: string,
  ): boolean =>
    nodes.some(
      node =>
        node !== reader &&
        node.kind !== 'Island' &&
        node.runIf == null &&
        [node.id, ...(node.completesIds ?? [])].some(
          id => id != null && reader.dependsOn?.includes(id),
        ) &&
        entityReadsOf(node)?.some(
          read =>
            read.entityTypeName === typeName &&
            read.paths.some(p => samePath(p, readPath)) &&
            entityFetchSelectsKey(node.subschema, read.selectionSet, typeName, key, planCtx),
        ),
    );

  return nodes.some(node => {
    const reads = entityReadsOf(node);
    if (node.kind === 'Island' || !reads) {
      const parentPaths =
        node.kind === 'BatchFetch' ? node.aliases.flatMap(a => a.flattenPaths) : node.flattenPaths;
      return parentPaths?.some(writes);
    }
    return reads.some(({ entityTypeName, paths }) => {
      const nested = paths.filter(writes);
      if (!nested.length) {
        return false;
      }
      const merged = planCtx.stitchingInfo?.mergedTypes[entityTypeName];
      const keys = mergeKeyNamesFromSelection(merged?.selectionSets.get(node.subschema));
      return nested.some(readPath =>
        keys.some(
          key =>
            !rootFieldSelectsKey(root, readPath, key) &&
            !earlierNodeSelectsKey(node, entityTypeName, readPath, key),
        ),
      );
    });
  });
}
