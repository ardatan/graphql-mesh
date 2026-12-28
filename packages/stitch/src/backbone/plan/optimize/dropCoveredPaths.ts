import type { FieldNode, GraphQLObjectType, GraphQLSchema, SelectionSetNode } from 'graphql';
import { getNamedType, Kind } from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { memoize1 } from '@graphql-tools/utils';
import { entityFetchRequestSelection } from '../../preparePlanDocuments.js';
import { runIfKey } from '../../runIf.js';
import type { PathSegment, PlanDraftNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { fieldNodeKey } from '../selection/fieldNodeKey.js';
import { mergeKeyNamesFromSelection } from '../selection/mergeKeys.js';
import { selectionIsLeafOnly } from './batchShape.js';
import { waitsAmong } from './dependsOnCore.js';
import { entityBatchKey } from './fetchKeys.js';
import { pathsEqual } from './paths.js';
import { writesObjectAt } from './pathUse.js';
import {
  fieldsOnType,
  objectTypesOf,
  responseKeyOf,
  rootFieldsOf,
  selectionCoversType,
  selectionsOf,
  selectsKey,
  type FetchNode,
  type GatedSelection,
} from './rootCoverage.js';

type Selected = {
  selections: readonly GatedSelection[];
  types: readonly GraphQLObjectType[];
  /** The same as planned, with the fragments the request is built from. */
  planned: readonly GatedSelection[];
  /** Whether the request can lack what `@provides` adds, see {@link fieldIsHardToFind}. */
  providesUnsure: boolean;
  /** What `@provides` on the way here adds to the fields the subgraph has on its own. */
  provided: readonly GatedSelection[];
};

/**
 * Whether `finalizeGatewayRequest` can fail to match a requested field with the planned one, and
 * then leave out its `@provides` fields. It matches by path, with the fragments on the way. Those
 * can shift when several of them have the field, and one on an abstract type is split by type.
 */
function fieldIsHardToFind(
  schema: GraphQLSchema,
  planned: readonly GatedSelection[],
  type: GraphQLObjectType,
  responseKey: PathSegment,
): boolean {
  const holders = new Set<SelectionSetNode>();
  let underAbstract = false;
  const visit = (
    selectionSet: SelectionSetNode,
    inFragment: boolean,
    inAbstract: boolean,
  ): void => {
    for (const selection of selectionSet.selections) {
      if (selection.kind === Kind.INLINE_FRAGMENT) {
        const condition = selection.typeCondition?.name.value;
        if (!condition || objectTypesOf(schema, condition).includes(type)) {
          visit(
            selection.selectionSet,
            true,
            inAbstract || (condition != null && condition !== type.name),
          );
        }
      } else if (
        selection.kind === Kind.FIELD &&
        responseKeyOf(selection) === responseKey &&
        inFragment
      ) {
        holders.add(selectionSet);
        underAbstract ||= inAbstract;
      }
    }
  };
  for (const { selectionSet } of planned) {
    visit(selectionSet, false, false);
  }
  return underAbstract || holders.size > 1;
}

/**
 * What objects at `path` below `start` get, for each way to get there. Undefined when an object
 * can be there or not depending on a variable.
 */
function selectedAt(
  subschema: Subschema,
  start: Selected,
  path: readonly PathSegment[],
  { stitchingInfo }: PlanCtx,
): Selected[] | undefined {
  const { schema } = subschema;
  let ways = [start];
  for (const segment of path) {
    if (typeof segment === 'number') {
      continue;
    }
    const next: Selected[] = [];
    for (const { selections, types, planned, provided, providesUnsure } of ways) {
      for (const type of types) {
        const fields = fieldsOnType(schema, selections, type);
        if (!fields) {
          return undefined;
        }
        const steps = fields.filter(({ field }) => responseKeyOf(field) === segment);
        if (!steps.length) {
          continue;
        }
        const fieldName = steps[0]!.field.name.value;
        const fieldType = type.getFields()[fieldName]?.type;
        if (!fieldType || steps.some(step => step.gates.length > 0)) {
          return undefined;
        }
        const nested = (fieldsOnType(schema, provided, type) ?? []).filter(
          ({ field, gates }) => field.name.value === fieldName && gates.length === 0,
        );
        const own =
          stitchingInfo.mergedTypes[type.name]?.providedSelectionsByField?.get(subschema)?.[
            fieldName
          ];
        const unsure = providesUnsure || fieldIsHardToFind(schema, planned, type, segment);
        const plannedFields = fieldsOnType(schema, planned, type) ?? [];
        next.push({
          planned: selectionsOf(
            plannedFields.filter(({ field }) => responseKeyOf(field) === segment),
          ),
          providesUnsure: unsure,
          provided: unsure
            ? []
            : [...selectionsOf(nested), ...(own ? [{ selectionSet: own, gates: [] }] : [])],
          selections: selectionsOf(steps),
          types: objectTypesOf(schema, getNamedType(fieldType).name),
        });
      }
    }
    ways = next;
  }
  return ways;
}

/** `need` without the leaf fields that the subgraph only returns because of `@provides`. */
function withoutProvided(
  { schema }: Subschema,
  { selections, provided }: Selected,
  need: readonly GatedSelection[],
  type: GraphQLObjectType,
): readonly GatedSelection[] {
  const fields = fieldsOnType(schema, need, type);
  const have = fieldsOnType(schema, selections, type);
  const extra = fieldsOnType(schema, provided, type);
  if (!fields || !have || !extra?.length) {
    return need;
  }
  const isProvided = (field: FieldNode) =>
    !field.selectionSet &&
    !type.getFields()[field.name.value] &&
    extra.some(e => e.field.name.value === field.name.value && !e.gates.length) &&
    have.some(h => fieldNodeKey(h.field) === fieldNodeKey(field) && !h.gates.length);
  return fields
    .filter(({ field }) => !isProvided(field))
    .map(({ field, gates }) => ({
      selectionSet: { kind: Kind.SELECTION_SET, selections: [field] },
      gates,
    }));
}

const isPlainEntityFetch = (fetch: FetchNode): boolean =>
  fetch.entityTypeName != null &&
  !fetch.rootField &&
  !fetch.contextArguments &&
  !fetch.subschema.transforms?.length;

/**
 * Collects the fetches of a tree in order. False when the tree has another kind of node, which can
 * write or read objects that the checks here do not see.
 */
function collectPlainFetches(node: PlanDraftNode, fetches: FetchNode[]): boolean {
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    return node.nodes.every(child => collectPlainFetches(child, fetches));
  }
  if (node.kind !== 'Fetch' || node.resolveToWrite || node.continue) {
    return false;
  }
  fetches.push(node);
  return true;
}

/**
 * Drop the paths of entity fetches where another fetch already returns the same fields, before
 * fetches are joined. A joined fetch asks for the fields of all its parts at every path, so later
 * it is no longer visible that one path needed nothing.
 */
export function dropCoveredEntityPaths(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  const fetches: FetchNode[] = [];
  if (!collectPlainFetches(root, fetches) || fetches.length < 3) {
    return root;
  }
  const pathsOf = new Map<FetchNode, PathSegment[][]>();
  /** The fetches with each path, in order. Paths dropped since then are still listed. */
  const fetchesByPath = new Map<string, { path: PathSegment[]; fetches: Set<FetchNode> }>();
  for (const fetch of fetches) {
    const paths = fetch.flattenPaths ?? [];
    pathsOf.set(fetch, paths);
    for (const path of paths) {
      const key = path.join('\0');
      const atPath = fetchesByPath.get(key);
      if (atPath) {
        atPath.fetches.add(fetch);
      } else {
        fetchesByPath.set(key, { path, fetches: new Set([fetch]) });
      }
    }
  }
  const fetchesAt = (path: PathSegment[]): FetchNode[] =>
    [...(fetchesByPath.get(path.join('\0'))?.fetches ?? [])].filter(fetch =>
      pathsOf.get(fetch)!.some(p => pathsEqual(p, path)),
    );
  const rootFields = fetches.filter(fetch => fetch.rootField).flatMap(rootFieldsOf);
  const requestedBy = memoize1((fetch: FetchNode): GatedSelection[] => [
    {
      selectionSet: entityFetchRequestSelection(
        fetch.subschema,
        fetch.selectionSet,
        fetch.entityTypeName!,
        planCtx,
      ),
      gates: [],
    },
  ]);
  const waitsFor = waitsAmong(fetches, planCtx);
  const typesOf = (fetch: FetchNode, { schema }: Subschema) =>
    objectTypesOf(schema, fetch.entityTypeName!);

  const sameFetchCovers = (fetch: FetchNode, path: PathSegment[]): boolean => {
    const types = typesOf(fetch, fetch.subschema);
    const leafOnly = selectionIsLeafOnly(fetch.selectionSet);
    const atPath = fetchesAt(path);
    return atPath.slice(0, atPath.indexOf(fetch)).some(
      other =>
        other.subschema === fetch.subschema &&
        other.entityTypeName === fetch.entityTypeName &&
        isPlainEntityFetch(other) &&
        // Fetches of leaf fields share a request anyway, and join best with their paths complete.
        !(leafOnly && selectionIsLeafOnly(other.selectionSet)) &&
        (!runIfKey(other.runIf) || runIfKey(other.runIf) === runIfKey(fetch.runIf)) &&
        types.length > 0 &&
        types.every(type =>
          selectionCoversType(fetch.subschema, requestedBy(other), requestedBy(fetch), type, {
            gatewaySchema: planCtx.schema,
          }),
        ) &&
        // One with the same fields waits for the same fetches, so not for this one.
        (entityBatchKey(other) === entityBatchKey(fetch) || !waitsFor(other).has(fetch)),
    );
  };

  /** Whether fetches below `path` find their merge keys without `fetch`, which can add them. */
  const readersHaveKeys = (
    fetch: FetchNode,
    path: PathSegment[],
    subschema: Subschema,
    at: Selected,
  ): boolean =>
    [...fetchesByPath.values()].every(({ path: readPath }) => {
      if (readPath.length <= path.length || !writesObjectAt(readPath, path, fetch.selectionSet)) {
        return true;
      }
      const readers = fetchesAt(readPath).filter(reader => reader !== fetch);
      const ways =
        readers.length > 0 && selectedAt(subschema, at, readPath.slice(path.length), planCtx);
      return readers.every(reader => {
        const keys = mergeKeyNamesFromSelection(
          planCtx.stitchingInfo.mergedTypes[reader.entityTypeName!]?.selectionSets.get(
            reader.subschema,
          ),
        );
        return (
          ways &&
          isPlainEntityFetch(reader) &&
          ways.every(way =>
            typesOf(reader, subschema)
              .filter(type => way.types.includes(type))
              .every(type =>
                keys.every(key => selectsKey(subschema.schema, way.selections, type, key)),
              ),
          )
        );
      });
    });

  /** Whether another fetch returns `leaf` for the objects of `type` at a path below `fetch`. */
  const fetchedBelow = (
    fetch: FetchNode,
    path: PathSegment[],
    type: GraphQLObjectType,
    leaf: GatedSelection,
  ): boolean =>
    fetchesAt(path).some(
      other =>
        other !== fetch &&
        isPlainEntityFetch(other) &&
        (!runIfKey(other.runIf) || runIfKey(other.runIf) === runIfKey(fetch.runIf)) &&
        typesOf(other, fetch.subschema).some(t => t.name === type.name) &&
        selectionCoversType(other.subschema, requestedBy(other), [leaf], type, {
          gatewaySchema: planCtx.schema,
        }),
    );

  const selectedByPath = memoize1((_: FetchNode) => new Map<string, Selected[] | undefined>());
  /** What `fetch` asks for on the objects at `path` below its own. */
  const selectedBelow = (fetch: FetchNode, path: PathSegment[]): Selected[] | undefined => {
    const cache = selectedByPath(fetch);
    const key = path.join('\0');
    if (!cache.has(key)) {
      const start = {
        selections: requestedBy(fetch),
        types: typesOf(fetch, fetch.subschema),
        planned: [{ selectionSet: fetch.selectionSet, gates: [] }],
        providesUnsure: false,
        provided: [],
      };
      cache.set(key, selectedAt(fetch.subschema, start, path, planCtx));
    }
    return cache.get(key);
  };

  /** Whether `fetch` can still be joined with another one, which repeats fields in the request. */
  const mayJoin = (fetch: FetchNode, path: PathSegment[]): boolean =>
    fetches.some(
      other =>
        other !== fetch &&
        other.subschema === fetch.subschema &&
        !other.rootField &&
        pathsOf
          .get(other)!
          .some(
            base =>
              other.entityTypeName === fetch.entityTypeName ||
              (base.length < path.length && writesObjectAt(path, base, other.selectionSet)),
          ),
    );

  const parentsCover = (fetch: FetchNode, path: PathSegment[]): boolean => {
    if (
      rootFields.some(field => writesObjectAt(path, [responseKeyOf(field)], field.selectionSet))
    ) {
      return false;
    }
    let covered = false;
    const above = new Set(path.flatMap((_, length) => fetchesAt(path.slice(0, length))));
    above.delete(fetch);
    for (const other of above) {
      // At its own paths an entity fetch only fills objects that are there already.
      const bases = pathsOf
        .get(other)!
        .filter(
          base => base.length < path.length && writesObjectAt(path, base, other.selectionSet),
        );
      if (!bases.length) {
        continue;
      }
      if (!isPlainEntityFetch(other)) {
        return false;
      }
      for (const base of bases) {
        const ways = selectedBelow(other, path.slice(base.length));
        if (!ways) {
          return false;
        }
        for (const found of ways) {
          const way =
            found.provided.length && mayJoin(other, path) ? { ...found, provided: [] } : found;
          const { selections, types } = way;
          const entityTypes = typesOf(fetch, other.subschema).filter(type => types.includes(type));
          const sameSubgraph = other.subschema === fetch.subschema;
          const need = requestedBy(fetch);
          if (
            !entityTypes.every(type =>
              selectionCoversType(
                other.subschema,
                selections,
                sameSubgraph ? need : withoutProvided(other.subschema, way, need, type),
                type,
                {
                  gatewaySchema: sameSubgraph ? planCtx.schema : undefined,
                  fetchedBelow: (below, nestedType, leaf) =>
                    fetchedBelow(fetch, [...path, ...below], nestedType, leaf),
                },
              ),
            )
          ) {
            return false;
          }
          if (
            entityTypes.length > 0 &&
            !readersHaveKeys(fetch, path, other.subschema, { ...way, types: entityTypes })
          ) {
            return false;
          }
          covered ||= entityTypes.length > 0;
        }
      }
    }
    return covered;
  };

  const changed = new Set<FetchNode>();
  // Deepest first, so that a fetch below that is not needed does not keep the ones above it.
  let candidates = fetches
    .filter(isPlainEntityFetch)
    .flatMap(fetch => pathsOf.get(fetch)!.map(path => ({ fetch, path })))
    .sort((a, b) => b.path.length - a.path.length);
  // A dropped path can be the only one that kept another, so repeat until none is dropped.
  for (let before = -1; candidates.length !== before;) {
    before = candidates.length;
    candidates = candidates.filter(({ fetch, path }) => {
      if (!sameFetchCovers(fetch, path) && !parentsCover(fetch, path)) {
        return true;
      }
      pathsOf.set(
        fetch,
        pathsOf.get(fetch)!.filter(p => p !== path),
      );
      changed.add(fetch);
      return false;
    });
  }
  if (!changed.size) {
    return root;
  }
  const rewrite = (node: PlanDraftNode): PlanDraftNode | null => {
    if (node.kind === 'Sequence' || node.kind === 'Parallel') {
      const nodes = node.nodes.map(rewrite).filter(n => n != null);
      return nodes.length ? { kind: node.kind, nodes } : null;
    }
    if (node.kind !== 'Fetch' || !changed.has(node)) {
      return node;
    }
    const flattenPaths = pathsOf.get(node)!;
    return flattenPaths.length ? { ...node, flattenPaths } : null;
  };
  return rewrite(root) ?? { kind: 'Parallel', nodes: [] };
}
