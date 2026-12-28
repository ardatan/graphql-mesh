import { getNamedType, isAbstractType, isListType, isNonNullType, isObjectType } from 'graphql';
import type { GraphQLNamedType, GraphQLSchema, SelectionSetNode } from 'graphql';
import type { BackboneExecutionContext, PathSegment, QueryPlanNode } from '../../types.js';
import { readRuntimeTypename } from '../runtimeTypename.js';

/**
 * Wait for the other fetches of a group when the chance that one of them has entities is at least
 * this high. A wrong guess costs one round trip, and a right guess saves one request.
 */
const WAIT_CHANCE = 0.95;
/** Chance that a nullable field without a value yet turns out to be `null`. */
const NULL_CHANCE = 0.2;
/** Items assumed for a list field without a value yet. */
const LIST_ITEMS = 2;

type EntityNode = Extract<QueryPlanNode, { kind: 'Fetch' | 'BatchFetch' }>;

interface Selection {
  /** Concrete types whose selection at this place includes the field. */
  on: Set<string>;
  type: GraphQLNamedType;
  list: boolean;
  nonNull: boolean;
  children: SelectionTree;
}
type SelectionTree = Map<string, Selection>;

interface Candidate {
  value: Record<string, any> | null;
  type: GraphQLNamedType;
  chance: number;
}

const trees = new WeakMap<SelectionSetNode, SelectionTree>();

/** Concrete type names an object of `type` can have. */
function concreteNames(schema: GraphQLSchema, type: GraphQLNamedType): string[] {
  if (isAbstractType(type)) {
    return schema.getPossibleTypes(type).map(possible => possible.name);
  }
  return isObjectType(type) ? [type.name] : [];
}

function selectionTree(
  schema: GraphQLSchema,
  selectionSet: SelectionSetNode,
  type: GraphQLNamedType,
  fragments: BackboneExecutionContext['fragments'],
): SelectionTree {
  const tree: SelectionTree = new Map();
  const owners = concreteNames(schema, type);
  for (const selection of selectionSet.selections) {
    if (selection.kind === 'Field') {
      if (!selection.selectionSet) {
        continue;
      }
      const fieldName = selection.name.value;
      const present = owners.filter(name => {
        const owner = schema.getType(name);
        return isObjectType(owner) && owner.getFields()[fieldName] != null;
      });
      if (!present.length) {
        continue;
      }
      const owner = schema.getType(present[0]!);
      const fieldType = isObjectType(owner) ? owner.getFields()[fieldName]!.type : null;
      if (!fieldType) {
        continue;
      }
      const key = selection.alias?.value ?? fieldName;
      let entry = tree.get(key);
      if (!entry) {
        const inner = isNonNullType(fieldType) ? fieldType.ofType : fieldType;
        entry = {
          on: new Set(),
          type: getNamedType(fieldType),
          list: isListType(inner),
          nonNull: isNonNullType(fieldType),
          children: new Map(),
        };
        tree.set(key, entry);
      }
      for (const name of present) {
        entry.on.add(name);
      }
      mergeInto(
        entry.children,
        selectionTree(schema, selection.selectionSet, entry.type, fragments),
      );
    } else if (selection.kind === 'InlineFragment') {
      const next = selection.typeCondition
        ? schema.getType(selection.typeCondition.name.value)
        : type;
      if (next) {
        mergeInto(tree, selectionTree(schema, selection.selectionSet, next, fragments));
      }
    } else {
      const fragment = fragments[selection.name.value];
      const fragmentType = fragment && schema.getType(fragment.typeCondition.name.value);
      if (fragment && fragmentType) {
        mergeInto(tree, selectionTree(schema, fragment.selectionSet, fragmentType, fragments));
      }
    }
  }
  return tree;
}

function mergeInto(target: SelectionTree, source: SelectionTree): void {
  for (const [key, entry] of source) {
    const existing = target.get(key);
    if (!existing) {
      target.set(key, entry);
      continue;
    }
    for (const name of entry.on) {
      existing.on.add(name);
    }
    mergeInto(existing.children, entry.children);
  }
}

function operationTree(ctx: BackboneExecutionContext): SelectionTree {
  const rootType = ctx.schema.getQueryType();
  let tree = trees.get(ctx.operation.selectionSet);
  if (!tree && rootType) {
    tree = selectionTree(ctx.schema, ctx.operation.selectionSet, rootType, ctx.fragments);
    trees.set(ctx.operation.selectionSet, tree);
  }
  return tree ?? new Map();
}

/** Chance that `path` leads to at least one entity of `entityTypeName`, given the data so far. */
function pathChance(
  ctx: BackboneExecutionContext,
  tree: SelectionTree,
  path: readonly PathSegment[],
  entityTypeName: string,
): number {
  const schema = ctx.schema;
  const queryType = schema.getQueryType();
  if (!queryType) {
    return 1;
  }
  let candidates: Candidate[] = [{ value: ctx.data, type: queryType, chance: 1 }];
  let level = tree;
  for (const segment of path) {
    if (typeof segment === 'number') {
      continue;
    }
    const entry = level.get(segment);
    if (!entry) {
      return 0;
    }
    const next: Candidate[] = [];
    for (const candidate of candidates) {
      const names = concreteNames(schema, candidate.type);
      const matching = names.filter(name => entry.on.has(name)).length;
      if (!matching || !names.length) {
        continue;
      }
      if (candidate.value && segment in candidate.value) {
        const value = candidate.value[segment];
        if (value == null) {
          continue;
        }
        for (const item of Array.isArray(value) ? value : [value]) {
          if (item == null || typeof item !== 'object') {
            continue;
          }
          const typename = readRuntimeTypename(item);
          const runtimeType = typename ? schema.getType(typename) : undefined;
          next.push({
            value: item,
            type: runtimeType ?? entry.type,
            chance: 1,
          });
        }
        continue;
      }
      // No value yet: estimate from the field type and the selection.
      const items = entry.list ? LIST_ITEMS : 1;
      const chance =
        candidate.chance * (matching / names.length) * (entry.nonNull ? 1 : 1 - NULL_CHANCE);
      for (let i = 0; i < items; i++) {
        next.push({ value: null, type: entry.type, chance });
      }
    }
    candidates = next;
    level = entry.children;
  }
  let miss = 1;
  for (const candidate of candidates) {
    const names = concreteNames(schema, candidate.type);
    if (names.includes(entityTypeName) && names.length) {
      miss *= 1 - candidate.chance / names.length;
    }
  }
  return 1 - miss;
}

function nodeChance(ctx: BackboneExecutionContext, tree: SelectionTree, node: EntityNode): number {
  const parts =
    node.kind === 'BatchFetch'
      ? node.aliases
      : node.entityTypeName
        ? [{ entityTypeName: node.entityTypeName, flattenPaths: node.flattenPaths ?? [] }]
        : [];
  let miss = 1;
  for (const part of parts) {
    for (const path of part.flattenPaths) {
      miss *= 1 - pathChance(ctx, tree, path, part.entityTypeName);
    }
  }
  return 1 - miss;
}

/**
 * Whether ready fetches of a group should wait for the fetches that are not ready yet. Waiting
 * costs nothing when the ready fetches have no entities. Otherwise they wait only when a fetch
 * that is not ready yet very likely has entities.
 */
export function waitForGroup(
  ctx: BackboneExecutionContext,
  ready: EntityNode[],
  later: EntityNode[],
  readyHaveEntities: boolean,
): boolean {
  if (!readyHaveEntities) {
    return true;
  }
  const tree = operationTree(ctx);
  let miss = 1;
  for (const node of later) {
    miss *= 1 - nodeChance(ctx, tree, node);
  }
  return 1 - miss >= WAIT_CHANCE;
}
