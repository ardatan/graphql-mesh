import { isUnionType, Kind, type FieldNode, type SelectionSetNode } from 'graphql';
import type { PathSegment, StitchScopedDependencyRemaps } from '../../../types.js';
import { selectionCovers } from '../../optimize/annotateCore.js';
import { RESOLVE_TO_RSS_ALIAS_PREFIX } from '../../resolveTo/config.js';
import type { FieldNodesByFieldTable, PlanCtx } from '../../resolveTo/deps.js';
import { fieldsConflict, responseNameOf } from '../conflicts.js';
import {
  concreteTypesOf,
  fieldsAtPath,
  producedFieldsAt,
  typesAlongPath,
  type Producer,
  type ScopedField,
  type TypeScope,
} from './scopes.js';

export type Remaps = Record<string, string>;
/** Concrete types at each depth that varies. Types in one set share the same suppliers. */
type Types = ReadonlyMap<number, ReadonlySet<string>>;
type Entry = { types: Types; remaps: Remaps };

export function fieldNamesIn(selectionSet: SelectionSetNode, into: Set<string> = new Set()) {
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      into.add(sel.name.value);
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      fieldNamesIn(sel.selectionSet, into);
    }
  }
  return into;
}

function supplies(field: FieldNode, dep: FieldNode, planCtx: PlanCtx): boolean {
  return (
    field.name.value === dep.name.value &&
    !fieldsConflict(
      { ...field, alias: undefined },
      { ...dep, alias: undefined },
      planCtx.schema,
      planCtx.fragments,
    ) &&
    (!dep.selectionSet ||
      (!!field.selectionSet && selectionCovers(field.selectionSet, dep.selectionSet)))
  );
}

/**
 * One response name that holds the same requirement. The name the callback expects wins,
 * then an alias the planner allocated for the requirement, then any other equivalent alias.
 */
function chosenName(names: ReadonlySet<string>, expected: string): string {
  if (!names.size || names.has(expected)) {
    return expected;
  }
  const sorted = [...names].sort();
  return sorted.find(name => name.startsWith(RESOLVE_TO_RSS_ALIAS_PREFIX)) ?? sorted[0]!;
}

function depsOf(planCtx: PlanCtx, typeName: string, fieldName: string): FieldNode[] {
  const base = planCtx.stitchingInfo.fieldNodesByField as FieldNodesByFieldTable | undefined;
  return (
    base?.[typeName]?.[fieldName] ?? planCtx.fieldNodesByFieldOverlay[typeName]?.[fieldName] ?? []
  );
}

/** Name the merge callback reads. An isolated overlay entry still stands for this name. */
function expectedName(dep: FieldNode, table: Remaps | undefined): string {
  const name = responseNameOf(dep);
  if (!table || table[name] != null) {
    return name;
  }
  return Object.entries(table).find(([, to]) => to === name)?.[0] ?? name;
}

function inScope(scope: TypeScope, types: Types): boolean {
  for (const [depth, chosen] of types) {
    const allowed = scope.get(depth);
    if (allowed && !allowed.has(chosen.values().next().value!)) {
      return false;
    }
  }
  return true;
}

/** Combinations of the concrete types at the depths where some scope narrows them. */
function typeCombinations(
  planCtx: PlanCtx,
  typeName: string,
  path: PathSegment[],
  consumer: TypeScope,
  fields: ScopedField[],
): Types[] {
  const along = typesAlongPath(path, planCtx);
  let combinations: Types[] = [new Map()];
  for (let depth = 1; depth <= path.length; depth++) {
    const scopes = fields.flatMap(({ scope }) => scope.get(depth) ?? []);
    if (!scopes.length) {
      continue;
    }
    if (depth === path.length && isUnionType(planCtx.schema.getType(typeName))) {
      continue;
    }
    const all =
      consumer.get(depth) ??
      (along[depth]!.size ? along[depth]! : new Set(scopes.flatMap(scope => [...scope])));
    // Types that the same scopes admit behave alike, so they share one combination.
    const groups = new Map<string, Set<string>>();
    for (const type of all) {
      const key = scopes.map(scope => (scope.has(type) ? '1' : '0')).join('');
      const group = groups.get(key) ?? new Set<string>();
      group.add(type);
      groups.set(key, group);
    }
    if (groups.size > 1) {
      combinations = combinations.flatMap(combo =>
        [...groups.values()].map(group => new Map(combo).set(depth, group)),
      );
    }
  }
  return combinations;
}

export function remapsOnPath(
  planCtx: PlanCtx,
  producers: Producer[],
  typeName: string,
  fieldNames: Set<string>,
  path: PathSegment[],
  consumer: TypeScope,
): Entry[] {
  const entityTypes = concreteTypesOf(planCtx.schema, typeName);
  const produced = producedFieldsAt(producers, path, planCtx).filter(({ scope }) => {
    for (const [depth, allowed] of scope) {
      const wanted = consumer.get(depth) ?? (depth === path.length ? entityTypes : undefined);
      if (wanted && ![...allowed].some(type => wanted.has(type))) {
        return false;
      }
    }
    return true;
  });
  const owners = [...fieldNames].flatMap(fieldName => {
    const deps = depsOf(planCtx, typeName, fieldName);
    if (!deps.length) {
      return [];
    }
    const table = planCtx.resolveToRssRemaps.get(`${typeName}.${fieldName}`);
    return [
      {
        fieldName,
        deps: deps.map(dep => ({
          expected: expectedName(dep, table),
          suppliers: produced.filter(({ field }) => supplies(field, dep, planCtx)),
        })),
      },
    ];
  });
  const selected = fieldsAtPath(planCtx.operation.selectionSet, 0, path, new Map(), planCtx).filter(
    ({ field }) => fieldNames.has(field.name.value),
  );
  const relevant = [
    ...selected,
    ...owners.flatMap(owner => owner.deps.flatMap(dep => dep.suppliers)),
  ];
  const out: Entry[] = [];
  for (const types of typeCombinations(planCtx, typeName, path, consumer, relevant)) {
    const remaps: Remaps = Object.create(null);
    const seen = new Map<string, string>();
    const ambiguous = new Set<string>();
    let anyOwner = false;
    for (const owner of owners) {
      const own = selected.filter(({ field }) => field.name.value === owner.fieldName);
      if (own.length && !own.some(({ scope }) => inScope(scope, types))) {
        continue;
      }
      anyOwner = true;
      for (const { expected, suppliers } of owner.deps) {
        const names = new Set(
          suppliers
            .filter(({ scope }) => inScope(scope, types))
            .map(({ field }) => responseNameOf(field)),
        );
        const supplied = chosenName(names, expected);
        const previous = seen.get(expected);
        if (previous != null && previous !== supplied) {
          ambiguous.add(expected);
        }
        seen.set(expected, supplied);
        if (supplied !== expected) {
          remaps[expected] = supplied;
        }
      }
    }
    if (!anyOwner) {
      continue;
    }
    for (const name of ambiguous) {
      delete remaps[name];
    }
    out.push({ types, remaps });
  }
  return out;
}

export function scopedRemaps(
  path: PathSegment[],
  entries: Entry[],
): StitchScopedDependencyRemaps[] {
  const groups = new Map<string, { remaps: Remaps; members: Types[] }>();
  for (const { types, remaps } of entries) {
    if (!Object.keys(remaps).length) {
      continue;
    }
    const key = JSON.stringify(remaps);
    const group = groups.get(key) ?? { remaps, members: [] };
    group.members.push(types);
    groups.set(key, group);
  }
  const out: StitchScopedDependencyRemaps[] = [];
  for (const { remaps, members } of groups.values()) {
    const depths = [...members[0]!.keys()];
    if (depths.length === 1) {
      const depth = depths[0]!;
      const types = new Set(members.flatMap(member => [...member.get(depth)!]));
      out.push({ path, guards: [{ depth, types }], remaps });
      continue;
    }
    for (const member of members) {
      const guards = depths.map(depth => ({
        depth,
        types: member.get(depth)!,
      }));
      out.push({ path, guards, remaps });
    }
  }
  return out;
}

export function globalRemaps(planCtx: PlanCtx, typeName: string, fieldNames: Set<string>) {
  const remaps: Remaps = Object.create(null);
  const ambiguous = new Set<string>();
  for (const fieldName of fieldNames) {
    const own = planCtx.resolveToRssRemaps.get(`${typeName}.${fieldName}`);
    for (const [name, alias] of Object.entries(own ?? {})) {
      if (remaps[name] != null && remaps[name] !== alias) {
        ambiguous.add(name);
      }
      remaps[name] = alias;
    }
  }
  for (const fieldName of fieldNames) {
    const table = planCtx.resolveToRssRemaps.get(`${typeName}.${fieldName}`);
    for (const dep of depsOf(planCtx, typeName, fieldName)) {
      const name = expectedName(dep, table);
      if (remaps[name] != null && responseNameOf(dep) === name) {
        ambiguous.add(name);
      }
    }
  }
  for (const name of ambiguous) {
    delete remaps[name];
  }
  return Object.keys(remaps).length ? remaps : undefined;
}
