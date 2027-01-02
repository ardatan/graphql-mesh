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
import { runIfKey } from '../../../runIf.js';
import type { AncestorTypeGuard, PathSegment } from '../../../types.js';
import type { PlanCtx } from '../../resolveTo/deps.js';
import { responseNameOf } from '../conflicts.js';
import { gateCovers, withDirectives, type Gate } from './gates.js';

/** Concrete types that the object at each path depth must have. Depth 0 is the root. */
export type TypeScope = ReadonlyMap<number, ReadonlySet<string>>;

export type ScopedField = { field: FieldNode; scope: TypeScope; gate: Gate };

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
  gate?: Gate,
): ScopedField[] {
  const out: ScopedField[] = [];
  const seen = new Set<string>();
  const visit = (
    selections: readonly SelectionNode[],
    current: TypeScope,
    outer: Gate,
    key: string,
  ) => {
    for (const sel of selections) {
      const own = withDirectives(outer, sel.directives);
      if (sel.kind === Kind.FIELD) {
        out.push({ field: sel, scope: current, gate: own });
        continue;
      }
      const spread = sel.kind === Kind.FRAGMENT_SPREAD;
      const fragment = spread ? planCtx.fragments[sel.name.value] : sel;
      const condition = fragment?.typeCondition?.name.value;
      const inner = fragment && narrowed(current, depth, condition, planCtx.schema);
      if (!fragment || !inner) {
        continue;
      }
      const innerGate = spread ? withDirectives(own, fragment.directives) : own;
      const innerKey = condition ? `${key}.${condition}` : key;
      if (spread) {
        const visitKey = `${sel.name.value}${innerKey}|${runIfKey(innerGate)}`;
        if (seen.has(visitKey)) {
          continue;
        }
        seen.add(visitKey);
      }
      visit(fragment.selectionSet.selections, inner, innerGate, innerKey);
    }
  };
  visit(selectionSet.selections, scope, gate, '');
  return out;
}

/** True when `outer` applies wherever `inner` does. */
export function scopeCovers(outer: TypeScope, inner: TypeScope): boolean {
  for (const [depth, allowed] of outer) {
    const wanted = inner.get(depth);
    if (!wanted || (wanted !== allowed && [...wanted].some(type => !allowed.has(type)))) {
      return false;
    }
  }
  return true;
}

type ScopedSet = { set: SelectionSetNode; scope: TypeScope; gate: Gate };

/** Drop repeats of a selection set that another occurrence already covers. */
function addCovering(sets: ScopedSet[], next: ScopedSet) {
  const covers = (a: ScopedSet, b: ScopedSet) =>
    a.set === b.set && scopeCovers(a.scope, b.scope) && gateCovers(a.gate, b.gate);
  if (sets.some(entry => covers(entry, next))) {
    return;
  }
  for (let i = sets.length - 1; i >= 0; i--) {
    if (covers(next, sets[i]!)) {
      sets.splice(i, 1);
    }
  }
  sets.push(next);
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
  gate?: Gate,
): ScopedField[] {
  let sets: ScopedSet[] = [{ set: selectionSet, scope, gate }];
  for (let i = depth; i < path.length; i++) {
    const next: ScopedSet[] = [];
    for (const entry of sets) {
      for (const found of fieldsAtDepth(entry.set, i, entry.scope, planCtx, entry.gate)) {
        const { field } = found;
        if (responseNameOf(field) === path[i] && field.selectionSet) {
          addCovering(next, { set: field.selectionSet, scope: found.scope, gate: found.gate });
        }
      }
    }
    sets = next;
  }
  return sets.flatMap(entry =>
    fieldsAtDepth(entry.set, path.length, entry.scope, planCtx, entry.gate),
  );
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
        if (!next.includes(field.selectionSet)) {
          next.push(field.selectionSet);
        }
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

export type Guards = {
  parentTypeGuard?: readonly string[];
  ancestorTypeGuards?: readonly AncestorTypeGuard[];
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
