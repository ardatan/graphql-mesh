import {
  doTypesOverlap,
  getNamedType,
  isCompositeType,
  Kind,
  type DirectiveNode,
  type FieldNode,
  type GraphQLField,
  type GraphQLNamedType,
  type GraphQLSchema,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { collectExecutableNodes } from '../../planDependencies.js';
import { entityFetchRequestSelection } from '../../preparePlanDocuments.js';
import type { PathSegment, PlanDraftNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { collectRequiresDeps } from './dependsOnCore.js';
import { keySelectionSetsForSubschema, possibleObjectTypes } from './dependsOnHelpers.js';
import { nodeCompletesIdList } from './foldHelpers.js';
import type { ExecutableNode } from './nodeTypes.js';
import { fetchFlattenPaths, pathIsPrefix, pathsEqual } from './paths.js';

type FetchNode = Extract<PlanDraftNode, { kind: 'Fetch' }>;

/** What one fetch or one alias of a BatchFetch returns. */
export interface Producer {
  subschema: Subschema;
  typeName: string;
  paths: readonly PathSegment[][];
  selectionSet: SelectionSetNode;
  /** True when the producer runs only for some values of the variables. */
  gated: boolean;
}

export function nodeProducers(node: ExecutableNode, planCtx: PlanCtx): Producer[] | null {
  if (node.kind === 'Island' || node.continue) {
    return null;
  }
  const gated = node.runIf != null;
  if (node.kind === 'BatchFetch') {
    if (node.resolveToBatch) {
      return null;
    }
    return node.aliases.map(alias => ({
      subschema: node.subschema,
      typeName: alias.entityTypeName,
      paths: alias.flattenPaths,
      selectionSet: entityFetchRequestSelection(
        node.subschema,
        alias.selectionSet,
        alias.entityTypeName,
        planCtx,
      ),
      gated: gated || alias.runIf != null,
    }));
  }
  if (node.resolveToWrite || node.contextArguments?.length) {
    return null;
  }
  if (node.rootField) {
    const fields = node.rootFields?.length ? node.rootFields : [node.rootField];
    const queryType = node.subschema.transformedSchema?.getQueryType();
    const out: Producer[] = [];
    for (const field of fields) {
      const def = queryType?.getFields()[field.name.value];
      if (!def || !field.selectionSet) {
        return null;
      }
      const typeName = getNamedType(def.type).name;
      out.push({
        subschema: node.subschema,
        typeName,
        paths: [[field.alias?.value ?? field.name.value]],
        selectionSet: field.selectionSet,
        gated: gated || hasGate(field.directives),
      });
    }
    return out;
  }
  if (!node.entityTypeName) {
    return null;
  }
  return [
    {
      subschema: node.subschema,
      typeName: node.entityTypeName,
      paths: fetchFlattenPaths(node),
      selectionSet: entityFetchRequestSelection(
        node.subschema,
        node.selectionSet,
        node.entityTypeName,
        planCtx,
      ),
      gated,
    },
  ];
}

function hasGate(directives: readonly DirectiveNode[] | undefined): boolean {
  return directives?.some(d => d.name.value === 'skip' || d.name.value === 'include') ?? false;
}

/** Fields selected for objects of `type`, without those behind `@skip` or `@include`. */
function fieldsOn(
  selections: readonly SelectionNode[],
  schema: GraphQLSchema,
  type: GraphQLNamedType,
): FieldNode[] {
  return selections.flatMap(sel => {
    if (hasGate(sel.directives) || sel.kind === Kind.FRAGMENT_SPREAD) {
      return [];
    }
    if (sel.kind === Kind.FIELD) {
      return [sel];
    }
    const on = sel.typeCondition ? schema.getType(sel.typeCondition.name.value) : type;
    return isCompositeType(on) && isCompositeType(type) && doTypesOverlap(schema, on, type)
      ? fieldsOn(sel.selectionSet.selections, schema, type)
      : [];
  });
}

/** The selections of `producer` for the entity `typeName` at `path`. */
export function selectionsAt(
  producer: Producer,
  path: readonly PathSegment[],
  typeName: string,
): SelectionNode[] | null {
  const schema = producer.subschema.transformedSchema;
  const target = schema?.getType(typeName);
  if (!schema || !target) {
    return null;
  }
  for (const start of producer.paths) {
    if (!pathsEqual(start, path as PathSegment[]) && !pathIsPrefix(start, path as PathSegment[])) {
      continue;
    }
    let type: GraphQLNamedType | undefined = schema.getType(producer.typeName);
    let selections: readonly SelectionNode[] = producer.selectionSet.selections;
    for (const segment of path.slice(start.length)) {
      if (typeof segment !== 'string') {
        continue;
      }
      if (!type) {
        break;
      }
      const fields = fieldsOn(selections, schema, type).filter(
        field => (field.alias?.value ?? field.name.value) === segment,
      );
      const name = fields[0]?.name.value;
      const defs: GraphQLField<unknown, unknown>[] = name
        ? possibleObjectTypes(type, schema).flatMap(t => t.getFields()[name] ?? [])
        : [];
      const def = defs[0];
      if (!def) {
        type = undefined;
        break;
      }
      type = getNamedType(def.type);
      selections = fields.flatMap(field => field.selectionSet?.selections ?? []);
    }
    if (
      type &&
      isCompositeType(type) &&
      isCompositeType(target) &&
      doTypesOverlap(schema, type, target)
    ) {
      return fieldsOn(selections, schema, target);
    }
  }
  return null;
}

function allFields(selections: readonly SelectionNode[], name: string): FieldNode[] {
  return selections.flatMap(sel => {
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      return allFields(sel.selectionSet.selections, name);
    }
    return sel.kind === Kind.FIELD && (sel.alias?.value ?? sel.name.value) === name ? [sel] : [];
  });
}

export function sharesLeaf(
  reads: readonly SelectionNode[],
  given: readonly SelectionNode[],
): boolean {
  return reads.some(read => {
    if (read.kind === Kind.INLINE_FRAGMENT) {
      return sharesLeaf(read.selectionSet.selections, given);
    }
    if (read.kind !== Kind.FIELD || read.name.value === '__typename') {
      return false;
    }
    return allFields(given, read.alias?.value ?? read.name.value).some(
      field =>
        !read.selectionSet ||
        !field.selectionSet ||
        sharesLeaf(read.selectionSet.selections, field.selectionSet.selections),
    );
  });
}

export function returnsAll(
  reads: readonly SelectionNode[],
  given: readonly SelectionNode[],
): boolean {
  return reads.every(read => {
    if (read.kind === Kind.INLINE_FRAGMENT) {
      return returnsAll(read.selectionSet.selections, given);
    }
    if (read.kind !== Kind.FIELD) {
      return false;
    }
    if (read.name.value === '__typename') {
      return true;
    }
    const key = read.alias?.value ?? read.name.value;
    const fields = given.filter(
      (sel): sel is FieldNode =>
        sel.kind === Kind.FIELD &&
        !hasGate(sel.directives) &&
        (sel.alias?.value ?? sel.name.value) === key,
    );
    if (!fields.length) {
      return false;
    }
    if (!read.selectionSet) {
      return true;
    }
    return returnsAll(
      read.selectionSet.selections,
      fields.flatMap(field => ungated(field.selectionSet?.selections ?? [])),
    );
  });
}

function ungated(selections: readonly SelectionNode[]): FieldNode[] {
  return selections.flatMap(sel => {
    if (hasGate(sel.directives) || sel.kind === Kind.FRAGMENT_SPREAD) {
      return [];
    }
    return sel.kind === Kind.FIELD ? [sel] : ungated(sel.selectionSet.selections);
  });
}

/** What the nodes awaited by an entity fetch return at each of its paths. */
export function awaitedFieldsIn(root: PlanDraftNode, planCtx: PlanCtx) {
  let byId: Map<string, ExecutableNode> | undefined;
  const producersOf = new Map<ExecutableNode, Producer[] | null>();
  const inspect = (fetch: FetchNode) => {
    if (!fetch.entityTypeName || !fetch.dependsOn?.length) {
      return null;
    }
    if (!byId) {
      byId = new Map();
      const nodes: ExecutableNode[] = [];
      collectExecutableNodes(root, nodes, {});
      for (const node of nodes) {
        for (const id of nodeCompletesIdList(node)) {
          byId.set(id, node);
        }
      }
    }
    const typeName = fetch.entityTypeName;
    const keys = keySelectionSetsForSubschema(
      planCtx.stitchingInfo.mergedTypes[typeName],
      fetch.subschema,
    );
    const required = collectRequiresDeps(planCtx.stitchingInfo, fetch, planCtx);
    const producers = fetch.dependsOn.flatMap(id => {
      const node = byId!.get(id);
      if (!node) {
        return [];
      }
      if (!producersOf.has(node)) {
        producersOf.set(node, nodeProducers(node, planCtx));
      }
      return producersOf.get(node) ?? [];
    });
    const own = fetch.selectionSet.selections.filter(
      sel => !keys.some(key => sharesLeaf([sel], key.selections)) && !sharesLeaf([sel], required),
    );
    const atPaths = fetchFlattenPaths(fetch).map(path =>
      producers.flatMap(producer => {
        const at = selectionsAt(producer, path, typeName);
        return at ? [{ producer, at }] : [];
      }),
    );
    return { keys, required, own, atPaths };
  };
  return {
    /** True when some of the fields of `fetch` are already returned by a node it waits for. */
    alreadyReturned(fetch: FetchNode): boolean {
      const found = inspect(fetch);
      return (
        found != null &&
        found.atPaths.some(given => given.some(({ at }) => sharesLeaf(found.own, at)))
      );
    },
    /**
     * True when the keys of `fetch` are selected for every value of the variables and none of
     * its own fields is there yet. Joining a fetch whose fields are already there with one at
     * another path would turn a request that is skipped into one that is sent.
     */
    keysAlwaysSelected(fetch: FetchNode): boolean {
      const found = inspect(fetch);
      if (!found || !found.keys.length || !found.atPaths.length) {
        return false;
      }
      const { keys, required, own, atPaths } = found;
      return atPaths.every(
        given =>
          given.some(
            ({ producer, at }) =>
              !producer.gated &&
              keys.some(key => returnsAll(key.selections, at)) &&
              returnsAll(required, at),
          ) && !given.some(({ at }) => sharesLeaf(own, at)),
      );
    },
  };
}
