import {
  getNamedType,
  isAbstractType,
  isInterfaceType,
  isObjectType,
  Kind,
  type FieldNode,
  type GraphQLSchema,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import { getDefinedRootType } from '@graphql-tools/utils';
import type { AncestorTypeGuard, PathSegment, PlanDraftNode } from '../../../types.js';
import type { PlanCtx } from '../../resolveTo/deps.js';
import { responseNameOf } from '../conflicts.js';

/** Concrete types that the object at each path depth must have. Depth 0 is the root. */
export type TypeScope = ReadonlyMap<number, ReadonlySet<string>>;

export type ScopedField = { field: FieldNode; scope: TypeScope };

export type Producer = { path: PathSegment[]; selectionSet: SelectionSetNode; scope: TypeScope };

export function concreteTypesOf(schema: GraphQLSchema, typeName: string): ReadonlySet<string> {
  const type = schema.getType(typeName);
  if (isAbstractType(type)) {
    return new Set(schema.getPossibleTypes(type).map(t => t.name));
  }
  return new Set([typeName]);
}

function narrowed(
  scope: TypeScope,
  depth: number,
  typeName: string | undefined,
  schema: GraphQLSchema,
): TypeScope | undefined {
  if (typeName == null || depth === 0 || !schema.getType(typeName)) {
    return scope;
  }
  const types = concreteTypesOf(schema, typeName);
  const outer = scope.get(depth);
  const next = outer ? new Set([...types].filter(t => outer.has(t))) : types;
  return next.size ? new Map(scope).set(depth, next) : undefined;
}

/** Fields of one object, each with the type conditions around it at `depth`. */
function fieldsAtDepth(
  selectionSet: SelectionSetNode,
  depth: number,
  scope: TypeScope,
  planCtx: PlanCtx,
): ScopedField[] {
  const out: ScopedField[] = [];
  const seen = new Set<string>();
  const visit = (selections: readonly SelectionNode[], current: TypeScope, key: string) => {
    for (const sel of selections) {
      if (sel.kind === Kind.FIELD) {
        out.push({ field: sel, scope: current });
        continue;
      }
      const spread = sel.kind === Kind.FRAGMENT_SPREAD;
      const fragment = spread ? planCtx.fragments[sel.name.value] : sel;
      const condition = fragment?.typeCondition?.name.value;
      const inner = fragment && narrowed(current, depth, condition, planCtx.schema);
      if (!fragment || !inner) {
        continue;
      }
      const innerKey = condition ? `${key}.${condition}` : key;
      if (spread) {
        const visitKey = `${sel.name.value}${innerKey}`;
        if (seen.has(visitKey)) {
          continue;
        }
        seen.add(visitKey);
      }
      visit(fragment.selectionSet.selections, inner, innerKey);
    }
  };
  visit(selectionSet.selections, scope, '');
  return out;
}

/**
 * Fields selected on the object at `path`, starting from `selectionSet` at `depth`. Type
 * conditions on the way stay attached to the depth they apply to.
 */
export function fieldsAtPath(
  selectionSet: SelectionSetNode,
  depth: number,
  path: PathSegment[],
  scope: TypeScope,
  planCtx: PlanCtx,
): ScopedField[] {
  let sets = [{ set: selectionSet, scope }];
  for (let i = depth; i < path.length; i++) {
    const next: typeof sets = [];
    for (const entry of sets) {
      for (const { field, scope: fieldScope } of fieldsAtDepth(
        entry.set,
        i,
        entry.scope,
        planCtx,
      )) {
        if (responseNameOf(field) === path[i] && field.selectionSet) {
          next.push({ set: field.selectionSet, scope: fieldScope });
        }
      }
    }
    sets = next;
  }
  return sets.flatMap(entry => fieldsAtDepth(entry.set, path.length, entry.scope, planCtx));
}

/** Concrete types the operation can return at each depth of `path`. */
export function typesAlongPath(path: PathSegment[], planCtx: PlanCtx): Array<Set<string>> {
  const { schema, operation } = planCtx;
  const root = getDefinedRootType(schema, operation.operation);
  const along: Array<Set<string>> = [new Set([root.name])];
  let sets = [operation.selectionSet];
  for (let depth = 0; depth < path.length; depth++) {
    const types = new Set<string>();
    const next: SelectionSetNode[] = [];
    for (const set of sets) {
      for (const { field, scope } of fieldsAtDepth(set, depth, new Map(), planCtx)) {
        if (responseNameOf(field) !== path[depth] || !field.selectionSet) {
          continue;
        }
        next.push(field.selectionSet);
        for (const owner of scope.get(depth) ?? along[depth]!) {
          const ownerType = schema.getType(owner);
          const def = isObjectType(ownerType) ? ownerType.getFields()[field.name.value] : null;
          if (def) {
            for (const t of concreteTypesOf(schema, getNamedType(def.type).name)) {
              types.add(t);
            }
          }
        }
      }
    }
    along.push(types);
    sets = next;
  }
  return along;
}

type Guards = {
  parentTypeGuard?: readonly string[];
  ancestorTypeGuards?: readonly AncestorTypeGuard[];
};

type ResolveToWrite = {
  responseKey: string;
  clientFieldNode?: FieldNode;
  resultPath?: string;
  resultSelection?: string;
  resultType?: string;
  sourceSelectionSet?: string;
};

/** Types a plan node writes to at `depth`, from its type and the guards it carries. */
export function nodeScope(
  node: Guards,
  depth: number,
  typeName: string | undefined,
  schema: GraphQLSchema,
): TypeScope {
  let scope: TypeScope = new Map();
  const narrow = (at: number, name: string) => {
    scope = narrowed(scope, at, name, schema) ?? scope;
  };
  for (const guard of node.ancestorTypeGuards ?? []) {
    for (const name of guard.types) {
      narrow(guard.depth, name);
    }
  }
  const type = typeName == null ? undefined : schema.getType(typeName);
  // Union merges also accept stubs whose runtime type is not a member of the union.
  if (isObjectType(type) || isInterfaceType(type)) {
    narrow(depth, type.name);
  }
  for (const name of node.parentTypeGuard ?? []) {
    narrow(depth, name);
  }
  return scope;
}

function addProducersAt(
  producers: Producer[],
  node: Guards,
  paths: PathSegment[][],
  selectionSet: SelectionSetNode,
  typeName: string | undefined,
  schema: GraphQLSchema,
  write?: ResolveToWrite,
) {
  const reshaped =
    write?.resultPath || write?.resultSelection || write?.resultType || write?.sourceSelectionSet;
  const written = reshaped ? write?.clientFieldNode?.selectionSet : selectionSet;
  if (!written) {
    return;
  }
  const seen = new Set<string>();
  for (const path of paths) {
    const key = path.join('.');
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    producers.push({
      path: write ? [...path, write.responseKey] : path,
      selectionSet: written,
      scope: nodeScope(node, path.length, typeName, schema),
    });
  }
}

function addProducers(node: PlanDraftNode, schema: GraphQLSchema, producers: Producer[]) {
  switch (node.kind) {
    case 'Sequence':
    case 'Parallel':
      for (const child of node.nodes) {
        addProducers(child, schema, producers);
      }
      return;
    case 'Condition':
      for (const branch of [node.ifClause, node.elseClause]) {
        if (branch) {
          addProducers(branch, schema, producers);
        }
      }
      return;
    case 'Fetch':
      if (node.flattenPaths?.length) {
        addProducersAt(
          producers,
          node,
          node.flattenPaths,
          node.selectionSet,
          node.resolveToWrite ? node.parentTypeName : node.entityTypeName,
          schema,
          node.resolveToWrite,
        );
      } else if (!node.entityTypeName) {
        // A root fetch can omit flatten paths. Its nested selection lives on the root fields.
        const fields = node.rootFields?.length
          ? node.rootFields
          : node.rootField
            ? [node.rootField]
            : [];
        for (const field of fields) {
          if (field.selectionSet) {
            producers.push({
              path: [responseNameOf(field)],
              selectionSet: field.selectionSet,
              scope: new Map(),
            });
          }
        }
      }
      break;
    case 'BatchFetch':
      for (const alias of node.aliases) {
        addProducersAt(
          producers,
          node,
          alias.flattenPaths,
          alias.selectionSet,
          alias.entityTypeName,
          schema,
          node.resolveToBatch,
        );
      }
      break;
  }
  if (node.continue) {
    addProducers(node.continue, schema, producers);
  }
}

export function producersOf(root: PlanDraftNode, schema: GraphQLSchema): Producer[] {
  const producers: Producer[] = [];
  addProducers(root, schema, producers);
  return producers;
}

/** Fields that any producer selects on the object at `path`. */
export function producedFieldsAt(
  producers: Producer[],
  path: PathSegment[],
  planCtx: PlanCtx,
): ScopedField[] {
  const out: ScopedField[] = [];
  for (const { path: from, selectionSet, scope } of producers) {
    if (from.length <= path.length && from.every((seg, i) => seg === path[i])) {
      out.push(...fieldsAtPath(selectionSet, from.length, path, scope, planCtx));
    }
  }
  return out;
}
