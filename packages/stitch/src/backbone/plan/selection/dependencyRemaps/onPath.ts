import { isUnionType, Kind, type FieldNode, type SelectionSetNode } from 'graphql';
import { andRunIf } from '../../../runIf.js';
import type { PathSegment, StitchScopedDependencyRemaps } from '../../../types.js';
import { selectionCovers } from '../../optimize/annotateCore.js';
import type { FieldNodesByFieldTable, PlanCtx } from '../../resolveTo/deps.js';
import { fieldsConflict, responseNameOf } from '../conflicts.js';
import {
  decideRemaps,
  sortedSuppliers,
  type Entry,
  type Occurrence,
  type Owner,
  type Remaps,
} from './decide.js';
import { anyGate, nestedGate, type Gate } from './gates.js';
import { producedFieldsAt, type Producer } from './producers.js';
import {
  concreteTypesOf,
  fieldsAtPath,
  typesAlongPath,
  type ScopedField,
  type TypeScope,
} from './scopes.js';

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

export function remapsOnPath(
  planCtx: PlanCtx,
  producers: Producer[],
  typeName: string,
  selectionSet: SelectionSetNode,
  path: PathSegment[],
  consumer: TypeScope,
  gate: Gate,
): Entry[] {
  const fieldNames = fieldNamesIn(selectionSet);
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
  let id = 0;
  const occurrence = ({ field, scope, gate }: ScopedField): Occurrence => ({
    id: id++,
    name: responseNameOf(field),
    scope,
    gate,
  });
  const selected = fieldsAtPath(planCtx.operation.selectionSet, 0, path, new Map(), planCtx);
  const fetched = fieldsAtPath(selectionSet, path.length, path, new Map(), planCtx, gate);
  const owners: Owner[] = [];
  for (const fieldName of fieldNames) {
    const deps = depsOf(planCtx, typeName, fieldName);
    if (!deps.length) {
      continue;
    }
    const table = planCtx.resolveToRssRemaps.get(`${typeName}.${fieldName}`);
    const own = selected.filter(({ field }) => field.name.value === fieldName);
    const ownFetched = fetched.filter(({ field }) => field.name.value === fieldName);
    owners.push({
      index: owners.length,
      selected: own.length ? own.map(occurrence) : undefined,
      gate: ownFetched.length ? anyGate(ownFetched.map(f => f.gate)) : gate,
      deps: deps.map(dep => {
        const expected = expectedName(dep, table);
        const suppliers = produced
          .filter(({ field }) => supplies(field, dep, planCtx))
          .map(supplier => {
            const found = occurrence(supplier);
            if (dep.selectionSet && supplier.field.selectionSet) {
              const inner = nestedGate(
                supplier.field.selectionSet,
                dep.selectionSet,
                planCtx.fragments,
              );
              found.gate = andRunIf(found.gate, inner);
            }
            return found;
          });
        return { expected, suppliers: sortedSuppliers(suppliers, expected) };
      }),
    });
  }
  if (!owners.length) {
    return [];
  }
  const along = typesAlongPath(path, planCtx);
  const union = isUnionType(planCtx.schema.getType(typeName));
  return decideRemaps(
    owners,
    depth => (union && depth === path.length ? undefined : (consumer.get(depth) ?? along[depth]!)),
    path.length,
  );
}

export function scopedRemaps(
  path: PathSegment[],
  entries: Entry[],
): StitchScopedDependencyRemaps[] {
  const out: StitchScopedDependencyRemaps[] = [];
  for (const { types, remaps } of entries) {
    if (!Object.keys(remaps).length) {
      continue;
    }
    const guards = [...types].map(([depth, allowed]) => ({ depth, types: allowed }));
    const key = JSON.stringify(remaps);
    const twin =
      guards.length === 1
        ? out.find(
            o =>
              o.guards.length === 1 &&
              o.guards[0]!.depth === guards[0]!.depth &&
              JSON.stringify(o.remaps) === key,
          )
        : undefined;
    if (twin) {
      const { depth, types: before } = twin.guards[0]!;
      twin.guards = [{ depth, types: new Set([...before, ...guards[0]!.types]) }];
      continue;
    }
    out.push({ path, guards, remaps });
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
