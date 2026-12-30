import type { FieldNode, GraphQLObjectType, GraphQLSchema, SelectionSetNode } from 'graphql';
import { getNamedType, isObjectType, Kind } from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import { memoize1 } from '@graphql-tools/utils';
import { entityFetchRequestSelection } from '../../preparePlanDocuments.js';
import { sharesFragments } from '../../referencedFragments.js';
import { runIfKey } from '../../runIf.js';
import type { PathSegment, PlanDraftNode } from '../../types.js';
import { planFieldNodesByField, type PlanCtx } from '../resolveTo/deps.js';
import { mergeKeyNamesFromSelection } from '../selection/mergeKeys.js';
import { selectionIsLeafOnly } from './batchShape.js';
import { waitsAmong } from './dependsOnCore.js';
import { keySelectionSetsForSubschema } from './dependsOnHelpers.js';
import { entityBatchKey } from './fetchKeys.js';
import { pathIsPrefix } from './paths.js';
import { writesObjectAt } from './pathUse.js';
import {
  fieldsOnType,
  objectTypesOf,
  responseKeyOf,
  rootFieldsOf,
  sameField,
  selectionCoversType,
  selectionsOf,
  selectsKey,
  type FetchNode,
  type GatedSelection,
} from './rootCoverage.js';

type Selected = {
  selections: readonly GatedSelection[];
  types: readonly GraphQLObjectType[];
  /** The planned selection on the way here, with the fragments the request is built from. */
  planned: PlannedStep;
  /** What `@provides` on the way here adds to the fields the subgraph has on its own. */
  provided: readonly GatedSelection[];
};

type PlannedStep = {
  /** The step above, or the planned selection at the start. */
  from: PlannedStep | readonly GatedSelection[];
  type?: GraphQLObjectType;
  segment?: PathSegment;
  selections?: readonly GatedSelection[];
  /** Whether the request can lack what `@provides` adds, see {@link fieldIsHardToFind}. */
  unsure?: boolean;
};

function plannedSelections(schema: GraphQLSchema, step: PlannedStep): readonly GatedSelection[] {
  if (!step.selections) {
    const { from, type, segment } = step;
    if (!type) {
      step.selections = from as readonly GatedSelection[];
    } else {
      const above = plannedSelections(schema, from as PlannedStep);
      step.selections = selectionsOf(
        (fieldsOnType(schema, above, type) ?? []).filter(
          ({ field }) => responseKeyOf(field) === segment,
        ),
      );
    }
  }
  return step.selections;
}

function providesUnsure(schema: GraphQLSchema, step: PlannedStep): boolean {
  if (step.unsure === undefined) {
    const { from, type, segment } = step;
    step.unsure =
      type != null &&
      (providesUnsure(schema, from as PlannedStep) ||
        fieldIsHardToFind(schema, plannedSelections(schema, from as PlannedStep), type, segment!));
  }
  return step.unsure;
}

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

function mayHaveField(selectionSet: SelectionSetNode, key: string): boolean {
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      if (responseKeyOf(sel) === key) {
        return true;
      }
    } else if (sel.kind === Kind.INLINE_FRAGMENT && mayHaveField(sel.selectionSet, key)) {
      return true;
    }
  }
  return false;
}

function resolvesFragments(schema: GraphQLSchema, selectionSet: SelectionSetNode): boolean {
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FRAGMENT_SPREAD) {
      return false;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      const condition = sel.typeCondition?.name.value;
      if (
        (condition != null && !schema.getType(condition)) ||
        !resolvesFragments(schema, sel.selectionSet)
      ) {
        return false;
      }
    }
  }
  return true;
}

/**
 * What objects at `path` below `start` get, for each way to get there. Undefined when an object
 * can be there or not depending on a variable.
 */
function selectedAt(
  subschema: Subschema,
  start: Selected[],
  path: readonly PathSegment[],
  { stitchingInfo }: PlanCtx,
): Selected[] | undefined {
  const { schema } = subschema;
  let ways = start;
  for (const segment of path) {
    if (typeof segment === 'number') {
      continue;
    }
    const next: Selected[] = [];
    for (const { selections, types, planned, provided } of ways) {
      if (types.length > 1 && !selections.some(s => mayHaveField(s.selectionSet, segment))) {
        // Without the field on any type, only a fragment that cannot be resolved matters.
        if (selections.every(s => resolvesFragments(schema, s.selectionSet))) {
          continue;
        }
      }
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
        const nested = provided.length
          ? (fieldsOnType(schema, provided, type) ?? []).filter(
              ({ field, gates }) => field.name.value === fieldName && gates.length === 0,
            )
          : [];
        const own =
          stitchingInfo.mergedTypes[type.name]?.providedSelectionsByField?.get(subschema)?.[
            fieldName
          ];
        const step: PlannedStep = { from: planned, type, segment };
        next.push({
          planned: step,
          provided:
            (nested.length || own) && !providesUnsure(schema, step)
              ? [...selectionsOf(nested), ...(own ? [{ selectionSet: own, gates: [] }] : [])]
              : [],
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
  if (!provided.length) {
    return need;
  }
  const extra = fieldsOnType(schema, provided, type);
  if (!extra?.length) {
    return need;
  }
  const fields = fieldsOnType(schema, need, type);
  const have = fieldsOnType(schema, selections, type);
  if (!fields || !have) {
    return need;
  }
  const isProvided = (field: FieldNode) =>
    !field.selectionSet &&
    !type.getFields()[field.name.value] &&
    extra.some(e => e.field.name.value === field.name.value && !e.gates.length) &&
    have.some(h => !h.gates.length && sameField(h.field, field));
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

/** The fields of a selection set by response key, through inline fragments. */
type FieldIndex = Map<string, FieldNode[]> | null;

/** Null when a fragment spread can select anything. */
function indexFields(selectionSet: SelectionSetNode, index: Map<string, FieldNode[]>): FieldIndex {
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FRAGMENT_SPREAD) {
      return null;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      if (!indexFields(sel.selectionSet, index)) {
        return null;
      }
    } else {
      const key = responseKeyOf(sel);
      const fields = index.get(key);
      if (fields) {
        fields.push(sel);
      } else {
        index.set(key, [sel]);
      }
    }
  }
  return index;
}

const NO_NAMES: ReadonlySet<string> = new Set();
const providedNames = new WeakMap<StitchingInfo, Map<Subschema, Set<string>>>();

function collectNames(set: SelectionSetNode, names: Set<string>): void {
  for (const sel of set.selections) {
    if (sel.kind === Kind.FIELD) {
      names.add(sel.name.value);
    }
    if (sel.kind !== Kind.FRAGMENT_SPREAD && sel.selectionSet) {
      collectNames(sel.selectionSet, names);
    }
  }
}

/** Every field name that `@provides` can add for `subschema`. */
function providedBy(stitchingInfo: StitchingInfo, subschema: Subschema): ReadonlySet<string> {
  let bySubschema = providedNames.get(stitchingInfo);
  if (!bySubschema) {
    const found = new Map<Subschema, Set<string>>();
    for (const merged of Object.values(stitchingInfo.mergedTypes)) {
      merged.providedSelectionsByField?.forEach((byField, owner) => {
        let names = found.get(owner);
        if (!names) {
          names = new Set();
          found.set(owner, names);
        }
        for (const set of Object.values(byField)) {
          collectNames(set, names);
        }
      });
    }
    bySubschema = found;
    providedNames.set(stitchingInfo, found);
  }
  return bySubschema.get(subschema) ?? NO_NAMES;
}

/** One path of the response, with the fetches that still have it. */
type Place = {
  path: PathSegment[];
  parent: Place | undefined;
  children: Map<PathSegment, Place> | undefined;
  fetches: FetchNode[];
  /** Fetches that had this path at the start. */
  initial: FetchNode[];
  /** Whether a root field writes here. */
  rootWrites?: boolean;
  /** Fetches above that can write here, with their paths above. */
  writers?: Writer[];
  /** The last change above or below this path. */
  changedAt?: number;
};

const NO_FETCHES: FetchNode[] = [];

type Writer = { fetch: FetchNode; bases: PathSegment[][] };

type Candidate = {
  fetch: FetchNode;
  path: PathSegment[];
  place: Place;
  checkedAt: number;
  /** Subschemas for which {@link mayJoin} was true. */
  joinable?: Subschema[];
};

/**
 * Drop the paths of entity fetches where another fetch already returns the same fields, before
 * fetches are joined. A joined fetch asks for the fields of all its parts at every path, so later
 * it is no longer visible that one path needed nothing.
 */
export function dropCoveredEntityPaths(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  const fetches: FetchNode[] = [];
  // Coverage is read from expanded selections, and shared fragments are too large to expand.
  if (
    sharesFragments(planCtx.fragments) ||
    !collectPlainFetches(root, fetches) ||
    fetches.length < 3
  ) {
    return root;
  }
  const top: Place = { path: [], parent: undefined, children: undefined, fetches: [], initial: [] };
  const placeOf = (path: readonly PathSegment[], create: boolean): Place | undefined => {
    let place = top;
    for (let i = 0; i < path.length; i++) {
      const segment = path[i]!;
      let child = place.children?.get(segment);
      if (!child) {
        if (!create) {
          return undefined;
        }
        child = {
          path: i === path.length - 1 ? (path as PathSegment[]) : path.slice(0, i + 1),
          parent: place,
          children: undefined,
          fetches: NO_FETCHES,
          initial: NO_FETCHES,
        };
        (place.children ??= new Map()).set(segment, child);
      }
      place = child;
    }
    return place;
  };
  /** Paths left of the fetches that lost some. */
  const leftOf = new Map<FetchNode, PathSegment[][]>();
  const pathsOf = (fetch: FetchNode): PathSegment[][] =>
    leftOf.get(fetch) ?? fetch.flattenPaths ?? [];
  const candidates: Candidate[] = [];
  for (const fetch of fetches) {
    const paths = fetch.flattenPaths ?? [];
    const plain = isPlainEntityFetch(fetch);
    for (const path of paths) {
      const place = placeOf(path, true)!;
      if (place.initial === NO_FETCHES) {
        place.fetches = place.initial = [fetch];
      } else if (place.initial[place.initial.length - 1] !== fetch) {
        place.initial.push(fetch);
      }
      if (plain) {
        candidates.push({ fetch, path, place, checkedAt: 0 });
      }
    }
  }
  if (!candidates.length) {
    return root;
  }

  const indexes = new Map<SelectionSetNode, FieldIndex>();
  /** Whether `selectionSet` selects the fields of `path` from `start` on. */
  const reaches = (
    selectionSet: SelectionSetNode,
    path: readonly PathSegment[],
    start: number,
  ): boolean => {
    if (selectionSet.selections.length <= 8) {
      return scanReaches(selectionSet, path, start);
    }
    let index = indexes.get(selectionSet);
    if (index === undefined) {
      index = indexFields(selectionSet, new Map());
      indexes.set(selectionSet, index);
    }
    if (index === null) {
      return true;
    }
    const segment = path[start];
    const fields = typeof segment === 'string' ? index.get(segment) : undefined;
    if (!fields) {
      return false;
    }
    if (start === path.length - 1) {
      return true;
    }
    for (const field of fields) {
      if (field.selectionSet && reaches(field.selectionSet, path, start + 1)) {
        return true;
      }
    }
    return false;
  };
  const scanReaches = (
    selectionSet: SelectionSetNode,
    path: readonly PathSegment[],
    start: number,
  ): boolean => {
    const segment = path[start];
    for (const sel of selectionSet.selections) {
      if (sel.kind === Kind.FIELD) {
        if (
          responseKeyOf(sel) === segment &&
          (start === path.length - 1 ||
            (sel.selectionSet != null && reaches(sel.selectionSet, path, start + 1)))
        ) {
          return true;
        }
      } else if (sel.kind === Kind.FRAGMENT_SPREAD || scanReaches(sel.selectionSet, path, start)) {
        return true;
      }
    }
    return false;
  };
  const writes = (fetch: FetchNode, base: readonly PathSegment[], path: readonly PathSegment[]) =>
    fetch.selectionSet == null || reaches(fetch.selectionSet, path, base.length);

  const rootsByKey = new Map<PathSegment, FieldNode[]>();
  for (const fetch of fetches) {
    if (fetch.rootField) {
      for (const field of rootFieldsOf(fetch)) {
        const key = responseKeyOf(field);
        const list = rootsByKey.get(key);
        if (list) {
          list.push(field);
        } else {
          rootsByKey.set(key, [field]);
        }
      }
    }
  }
  const rootWrites = (place: Place): boolean => {
    if (place.rootWrites === undefined) {
      const { path } = place;
      const fields = path.length ? rootsByKey.get(path[0]!) : undefined;
      place.rootWrites =
        fields != null &&
        fields.some(
          field =>
            path.length === 1 || field.selectionSet == null || reaches(field.selectionSet, path, 1),
        );
    }
    return place.rootWrites;
  };

  const writersOf = (place: Place): Writer[] => {
    if (place.writers) {
      return place.writers;
    }
    const writers: Writer[] = [];
    place.writers = writers;
    let above: Place[] | undefined;
    for (let at = place.parent; at; at = at.parent) {
      if (at.initial.length) {
        (above ??= []).push(at);
      }
    }
    if (!above) {
      return writers;
    }
    const { path } = place;
    const seen = above.length > 1 ? new Set<FetchNode>() : undefined;
    for (let i = above.length - 1; i >= 0; i--) {
      for (const fetch of above[i]!.initial) {
        if (seen) {
          if (seen.has(fetch)) {
            continue;
          }
          seen.add(fetch);
        }
        let bases: PathSegment[][] | undefined;
        for (const base of fetch.flattenPaths!) {
          if (pathIsPrefix(base, path) && writes(fetch, base, path)) {
            (bases ??= []).push(base);
          }
        }
        if (bases) {
          writers.push({ fetch, bases });
        }
      }
    }
    return writers;
  };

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
  let waits: ReturnType<typeof waitsAmong> | undefined;
  const waitsFor = (fetch: FetchNode) => (waits ??= waitsAmong(fetches, planCtx))(fetch);
  const typesOf = (fetch: FetchNode, { schema }: Subschema) =>
    objectTypesOf(schema, fetch.entityTypeName!);
  const leafOnlyOf = memoize1((fetch: FetchNode) => selectionIsLeafOnly(fetch.selectionSet));
  const batchKeyOf = memoize1((fetch: FetchNode) => entityBatchKey(fetch));
  const runIfOf = memoize1((fetch: FetchNode) => runIfKey(fetch.runIf));
  const runsWith = (other: FetchNode, fetch: FetchNode) =>
    !other.runIf || !runIfOf(other) || runIfOf(other) === runIfOf(fetch);
  const sameCover = { gatewaySchema: planCtx.schema };

  const sameFetchCovers = (fetch: FetchNode, place: Place): boolean => {
    const atPath = place.fetches;
    if (atPath[0] === fetch) {
      return false;
    }
    for (let i = 0; i < atPath.length; i++) {
      const other = atPath[i]!;
      if (other === fetch) {
        return false;
      }
      if (
        other.subschema !== fetch.subschema ||
        other.entityTypeName !== fetch.entityTypeName ||
        !isPlainEntityFetch(other) ||
        // Fetches of leaf fields share a request anyway, and join best with their paths complete.
        (leafOnlyOf(fetch) && leafOnlyOf(other)) ||
        !runsWith(other, fetch)
      ) {
        continue;
      }
      const types = typesOf(fetch, fetch.subschema);
      if (
        types.length > 0 &&
        types.every(type =>
          selectionCoversType(
            fetch.subschema,
            requestedBy(other),
            requestedBy(fetch),
            type,
            sameCover,
          ),
        ) &&
        // One with the same fields waits for the same fetches, so not for this one.
        (batchKeyOf(other) === batchKeyOf(fetch) || !waitsFor(other).has(fetch))
      ) {
        return true;
      }
    }
    return false;
  };

  /** The merge keys of `reader`, one list for each entry point. */
  const keySetsOf = memoize1((reader: FetchNode) =>
    keySelectionSetsForSubschema(
      planCtx.stitchingInfo.mergedTypes[reader.entityTypeName!],
      reader.subschema,
    ).map(mergeKeyNamesFromSelection),
  );

  /** Whether fetches below `place` find their merge keys without `fetch`, which can add them. */
  const readersHaveKeys = (
    fetch: FetchNode,
    place: Place,
    subschema: Subschema,
    at: Selected,
  ): boolean => {
    const { path } = place;
    const visit = (below: Place): boolean => {
      if (below.fetches.length && writes(fetch, path, below.path)) {
        const readers = below.fetches.filter(reader => reader !== fetch);
        if (readers.length) {
          const ways = selectedAt(subschema, [at], below.path.slice(path.length), planCtx);
          if (!ways) {
            return false;
          }
          for (const reader of readers) {
            if (!isPlainEntityFetch(reader)) {
              return false;
            }
            const keySets = keySetsOf(reader);
            const readerTypes = typesOf(reader, subschema);
            for (const way of ways) {
              for (const type of readerTypes) {
                if (
                  way.types.includes(type) &&
                  keySets.length > 0 &&
                  !keySets.some(keys =>
                    keys.every(key => selectsKey(subschema.schema, way.selections, type, key)),
                  )
                ) {
                  return false;
                }
              }
            }
          }
        }
      }
      if (below.children) {
        for (const child of below.children.values()) {
          if (!visit(child)) {
            return false;
          }
        }
      }
      return true;
    };
    if (place.children) {
      for (const child of place.children.values()) {
        if (!visit(child)) {
          return false;
        }
      }
    }
    return true;
  };

  /** Whether another fetch returns `leaf` for the objects of `type` at a path below `fetch`. */
  const fetchedBelow = (
    fetch: FetchNode,
    path: PathSegment[],
    type: GraphQLObjectType,
    leaf: GatedSelection,
  ): boolean =>
    placeOf(path, false)?.fetches.some(
      other =>
        other !== fetch &&
        isPlainEntityFetch(other) &&
        runsWith(other, fetch) &&
        typesOf(other, fetch.subschema).some(t => t.name === type.name) &&
        selectionCoversType(other.subschema, requestedBy(other), [leaf], type, sameCover),
    ) ?? false;

  type Below = { ways: Selected[] | undefined; next?: Map<PathSegment, Below> };
  const belowOf = memoize1((fetch: FetchNode): Below => ({
    ways: [
      {
        selections: requestedBy(fetch),
        types: typesOf(fetch, fetch.subschema),
        planned: { from: [{ selectionSet: fetch.selectionSet, gates: [] }] },
        provided: [],
      },
    ],
  }));
  /** What `fetch` asks for on the objects at `path` below its own. */
  const selectedBelow = (fetch: FetchNode, path: PathSegment[], from: number) => {
    let at = belowOf(fetch);
    for (let i = from; i < path.length; i++) {
      const segment = path[i]!;
      if (typeof segment === 'number') {
        continue;
      }
      const below = (at.next ??= new Map());
      let next = below.get(segment);
      if (!next) {
        next = { ways: at.ways && selectedAt(fetch.subschema, at.ways, [segment], planCtx) };
        below.set(segment, next);
      }
      at = next;
    }
    return at.ways;
  };

  let bySubschema: Map<Subschema, FetchNode[]> | undefined;
  const entityFetchesOf = (subschema: Subschema): FetchNode[] => {
    if (!bySubschema) {
      bySubschema = new Map();
      for (const fetch of fetches) {
        if (!fetch.rootField) {
          const list = bySubschema.get(fetch.subschema);
          if (list) {
            list.push(fetch);
          } else {
            bySubschema.set(fetch.subschema, [fetch]);
          }
        }
      }
    }
    return bySubschema.get(subschema) ?? [];
  };
  /** Whether `fetch` can still be joined with another one, which repeats fields in the request. */
  const mayJoin = (fetch: FetchNode, path: PathSegment[]): boolean =>
    entityFetchesOf(fetch.subschema).some(
      other =>
        other !== fetch &&
        pathsOf(other).some(
          base =>
            other.entityTypeName === fetch.entityTypeName ||
            (base.length < path.length && writesObjectAt(path, base, other.selectionSet)),
        ),
    );

  const coveredBy = memoize1((_: Selected) => new Map<FetchNode, boolean>());
  const withoutProvides = memoize1((found: Selected): Selected => ({ ...found, provided: [] }));

  /** Fields that `fetch` asks for on its object type. */
  const neededFields = memoize1((fetch: FetchNode): FieldNode[] => {
    const type = fetch.subschema.schema.getType(fetch.entityTypeName!);
    if (!isObjectType(type)) {
      return [];
    }
    const own = type.getFields();
    const fields: FieldNode[] = [];
    const { selections } = fetch.selectionSet;
    for (const sel of selections) {
      if (sel.kind !== Kind.FIELD) {
        return [];
      }
      if (own[sel.name.value]) {
        fields.push(sel);
      }
    }
    if (selections.length > fields.length) {
      return [];
    }
    return fields.filter(field =>
      fields.every(
        other =>
          responseKeyOf(other) !== responseKeyOf(field) || other.name.value === field.name.value,
      ),
    );
  });

  /**
   * Whether `other` cannot return a field `fetch` asks for, because its subgraph has no such field
   * and no `@provides` adds it.
   */
  const cannotReturn = (other: FetchNode, fetch: FetchNode): boolean => {
    if (other.subschema === fetch.subschema) {
      return false;
    }
    const type = other.subschema.schema.getType(fetch.entityTypeName!);
    if (!isObjectType(type)) {
      return false;
    }
    const own = type.getFields();
    for (const field of neededFields(fetch)) {
      const name = field.name.value;
      if (!own[name] && !providedBy(planCtx.stitchingInfo, other.subschema).has(name)) {
        return true;
      }
    }
    return false;
  };

  let deps: ReturnType<typeof planFieldNodesByField> | null = null;
  const depsTable = () => (deps === null ? (deps = planFieldNodesByField(planCtx)) : deps);
  /** Whether a field of `set` that `type` lacks can add the response key `key`. */
  const addsKey = (
    schema: GraphQLSchema,
    set: SelectionSetNode,
    type: GraphQLObjectType,
    key: string,
  ): boolean => {
    const table = depsTable();
    if (!table) {
      return false;
    }
    const own = table[type.name];
    for (const sel of set.selections) {
      if (sel.kind === Kind.FIELD) {
        if (
          own &&
          !type.getFields()[sel.name.value] &&
          own[sel.name.value]?.some(dep => responseKeyOf(dep) === key)
        ) {
          return true;
        }
        continue;
      }
      const fragment = sel.kind === Kind.FRAGMENT_SPREAD ? planCtx.fragments[sel.name.value] : sel;
      if (!fragment) {
        continue;
      }
      const name = fragment.typeCondition?.name.value;
      const condition = name == null ? type : schema.getType(name);
      if (
        condition &&
        (!isObjectType(condition) || addsKey(schema, fragment.selectionSet, condition, key))
      ) {
        return true;
      }
    }
    return false;
  };

  const hasField = (set: SelectionSetNode, key: string): boolean => {
    for (const sel of set.selections) {
      if (sel.kind === Kind.FIELD) {
        if (responseKeyOf(sel) === key) {
          return true;
        }
        continue;
      }
      const fragment = sel.kind === Kind.FRAGMENT_SPREAD ? planCtx.fragments[sel.name.value] : sel;
      if (fragment && hasField(fragment.selectionSet, key)) {
        return true;
      }
    }
    return false;
  };

  type Sure = {
    type: GraphQLObjectType;
    sets: SelectionSetNode[];
    /** Whether a directive on the way here can leave out the objects. */
    gated?: boolean;
    below?: Map<string, Sure | null | false>;
  };
  const sureRoots = memoize1((fetch: FetchNode): Sure | null => {
    const type = fetch.subschema.schema.getType(fetch.entityTypeName!);
    return isObjectType(type) ? { type, sets: [fetch.selectionSet] } : null;
  });
  /**
   * The planned selections one field below `at`, when the request surely has that field. False
   * when the request surely does not have it, null when that is not clear.
   */
  const sureStep = (fetch: FetchNode, at: Sure, segment: string): Sure | null | false => {
    const below = (at.below ??= new Map());
    const known = below.get(segment);
    if (known !== undefined) {
      return known;
    }
    const { schema } = fetch.subschema;
    const { type, sets } = at;
    const own = type.getFields();
    const depsOf = depsTable()?.[type.name];
    let step: FieldNode | undefined;
    const next: SelectionSetNode[] = [];
    let clear = true;
    let gated = at.gated ?? false;
    const visit = (set: SelectionSetNode, inGated: boolean): void => {
      for (const sel of set.selections) {
        if (sel.kind === Kind.FIELD) {
          if (responseKeyOf(sel) === segment) {
            if (step && step.name.value !== sel.name.value) {
              clear = false;
            }
            gated ||= inGated || !!sel.directives?.length;
            step = sel;
            if (sel.selectionSet) {
              next.push(sel.selectionSet);
            }
          }
          if (depsOf && !own[sel.name.value]) {
            const added = depsOf[sel.name.value];
            if (added) {
              for (const dep of added) {
                if (responseKeyOf(dep) === segment) {
                  clear = false;
                }
              }
            }
          }
          continue;
        }
        const fragment =
          sel.kind === Kind.FRAGMENT_SPREAD ? planCtx.fragments[sel.name.value] : sel;
        if (!fragment) {
          continue;
        }
        const name = fragment.typeCondition?.name.value;
        const condition = name == null ? type : schema.getType(name);
        if (!condition) {
          continue;
        }
        if (condition === type) {
          visit(
            fragment.selectionSet,
            inGated || !!sel.directives?.length || !!fragment.directives?.length,
          );
        } else if (!isObjectType(condition)) {
          clear = false;
        }
      }
    };
    for (const set of sets) {
      visit(set, false);
    }
    let found: Sure | null | false = null;
    if (clear) {
      if (!step) {
        found = false;
      } else {
        const fieldDef = own[step.name.value];
        const nextType = fieldDef && getNamedType(fieldDef.type);
        if (isObjectType(nextType)) {
          found = { type: nextType, sets: next, gated };
        } else if (!fieldDef && step.name.value !== '__typename') {
          found = false;
        }
      }
    }
    below.set(segment, found);
    return found;
  };

  /**
   * What the planned selections already show about `other` at `path`. 'lacks' when it lacks a
   * field `fetch` asks for there, 'absent' when its request does not reach `path`.
   */
  const plannedAt = (
    other: FetchNode,
    from: number,
    fetch: FetchNode,
    path: PathSegment[],
  ): 'lacks' | 'absent' | undefined => {
    let at: Sure | null | false = sureRoots(other);
    for (let i = from; at && i < path.length; i++) {
      const segment = path[i]!;
      if (typeof segment === 'string') {
        at = sureStep(other, at, segment);
      }
    }
    if (at === false) {
      return 'absent';
    }
    if (!at || at.gated || at.type.name !== fetch.entityTypeName) {
      return undefined;
    }
    const needed = neededFields(fetch);
    if (!needed.length) {
      return undefined;
    }
    if (cannotReturn(other, fetch)) {
      return 'lacks';
    }
    const key = responseKeyOf(needed[0]!);
    const { schema } = other.subschema;
    const { type } = at;
    return at.sets.some(set => hasField(set, key) || addsKey(schema, set, type, key))
      ? undefined
      : 'lacks';
  };

  const parentsCover = (candidate: Candidate): boolean => {
    const { fetch, path, place } = candidate;
    candidate.joinable = undefined;
    const writers = writersOf(place);
    if (!writers.length || rootWrites(place)) {
      return false;
    }
    let covered = false;
    for (const { fetch: other, bases: allBases } of writers) {
      if (other === fetch) {
        continue;
      }
      // At its own paths an entity fetch only fills objects that are there already.
      const left = leftOf.get(other);
      const bases = left ? allBases.filter(b => left.includes(b)) : allBases;
      if (!bases.length) {
        continue;
      }
      if (!isPlainEntityFetch(other)) {
        return false;
      }
      for (const base of bases) {
        const planned = plannedAt(other, base.length, fetch, path);
        if (planned === 'lacks') {
          return false;
        }
        if (planned === 'absent') {
          continue;
        }
        const ways = selectedBelow(other, path, base.length);
        if (!ways) {
          return false;
        }
        for (const found of ways) {
          let way = found;
          if (found.provided.length && mayJoin(other, path)) {
            (candidate.joinable ??= []).push(other.subschema);
            way = withoutProvides(found);
          }
          const { selections, types } = way;
          const entityTypes = typesOf(fetch, other.subschema).filter(type => types.includes(type));
          if (!entityTypes.length) {
            continue;
          }
          const known = coveredBy(way);
          let covers = known.get(fetch);
          if (covers === undefined) {
            const sameSubgraph = other.subschema === fetch.subschema;
            const need = requestedBy(fetch);
            let asked = false;
            const options = {
              gatewaySchema: sameSubgraph ? planCtx.schema : undefined,
              fetchedBelow: (
                below: readonly string[],
                nestedType: GraphQLObjectType,
                leaf: GatedSelection,
              ) => {
                asked = true;
                return fetchedBelow(fetch, [...path, ...below], nestedType, leaf);
              },
            };
            covers = entityTypes.every(type =>
              selectionCoversType(
                other.subschema,
                selections,
                sameSubgraph ? need : withoutProvided(other.subschema, way, need, type),
                type,
                options,
              ),
            );
            // Without asking about fetches below, the answer is the same at every path.
            if (!asked) {
              known.set(fetch, covers);
            }
          }
          if (
            !covers ||
            !readersHaveKeys(fetch, place, other.subschema, { ...way, types: entityTypes })
          ) {
            return false;
          }
          covered = true;
        }
      }
    }
    return covered;
  };

  let changes = 0;
  const changedIn = new Map<Subschema, number>();
  const markBelow = (place: Place): void => {
    if (place.children) {
      for (const child of place.children.values()) {
        child.changedAt = changes;
        markBelow(child);
      }
    }
  };
  const stale = ({ place, checkedAt, joinable }: Candidate): boolean =>
    (place.changedAt ?? 0) > checkedAt ||
    (joinable?.some(subschema => (changedIn.get(subschema) ?? 0) > checkedAt) ?? false);
  // Deepest first, so that a fetch below that is not needed does not keep the ones above it.
  let open = candidates.sort((a, b) => b.path.length - a.path.length);
  // A dropped path can be the only one that kept another, so repeat until none is dropped.
  for (let before = -1; open.length !== before;) {
    before = open.length;
    const first = changes === 0;
    open = open.filter(candidate => {
      if (!first && !stale(candidate)) {
        return true;
      }
      const { fetch, path, place } = candidate;
      candidate.checkedAt = changes;
      // Only fewer fetches can cover this one at its own path later.
      if (!(first && sameFetchCovers(fetch, place)) && !parentsCover(candidate)) {
        return true;
      }
      const left = pathsOf(fetch).filter(p => p !== path);
      leftOf.set(fetch, left);
      if (!left.some(p => placeOf(p, false) === place)) {
        place.fetches = place.fetches.filter(f => f !== fetch);
      }
      changes++;
      changedIn.set(fetch.subschema, changes);
      for (let above = place.parent; above; above = above.parent) {
        above.changedAt = changes;
      }
      markBelow(place);
      return false;
    });
  }
  if (!leftOf.size) {
    return root;
  }
  const rewrite = (node: PlanDraftNode): PlanDraftNode | null => {
    if (node.kind === 'Sequence' || node.kind === 'Parallel') {
      const nodes = node.nodes.map(rewrite).filter(n => n != null);
      return nodes.length ? { kind: node.kind, nodes } : null;
    }
    if (node.kind !== 'Fetch' || !leftOf.has(node)) {
      return node;
    }
    const flattenPaths = leftOf.get(node)!;
    return flattenPaths.length ? { ...node, flattenPaths } : null;
  };
  return rewrite(root) ?? { kind: 'Parallel', nodes: [] };
}
