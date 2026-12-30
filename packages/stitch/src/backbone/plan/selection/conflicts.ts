import {
  isObjectType,
  Kind,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLSchema,
  type SelectionNode,
} from 'graphql';
import { fieldNodeKey } from './fieldNodeKey.js';
import { fragmentConditionCoversType } from './responseKeys.js';

type Fragments = Record<string, FragmentDefinitionNode>;

export function responseNameOf(field: FieldNode): string {
  return field.alias?.value ?? field.name.value;
}

function sameField(a: FieldNode, b: FieldNode): boolean {
  return (
    a.name.value === b.name.value &&
    (a.arguments?.length || b.arguments?.length
      ? fieldNodeKey({ ...a, alias: undefined }) === fieldNodeKey({ ...b, alias: undefined })
      : true)
  );
}

/**
 * Fields that can land on one object, by response name. Fields of every type condition count:
 * `... on Book { needed: id }` and `... on Toy { needed: rank }` conflict. With `typeName`,
 * fragments whose condition cannot match that type are left out.
 */
export function fieldsOnObject(
  selections: readonly SelectionNode[],
  schema: GraphQLSchema,
  fragments: Fragments,
  typeName?: string,
): Map<string, FieldNode[]> {
  const byName = new Map<string, FieldNode[]>();
  const seenSpreads = new Set<string>();
  const visit = (list: readonly SelectionNode[]) => {
    for (const sel of list) {
      if (sel.kind === Kind.FIELD) {
        const name = responseNameOf(sel);
        const fields = byName.get(name);
        if (fields) {
          fields.push(sel);
        } else {
          byName.set(name, [sel]);
        }
        continue;
      }
      if (sel.kind === Kind.FRAGMENT_SPREAD) {
        if (seenSpreads.has(sel.name.value)) {
          continue;
        }
        seenSpreads.add(sel.name.value);
      }
      const fragment = sel.kind === Kind.FRAGMENT_SPREAD ? fragments[sel.name.value] : sel;
      const condition = fragment?.typeCondition?.name.value;
      if (
        fragment &&
        (typeName == null ||
          condition == null ||
          fragmentConditionCoversType(condition, typeName, schema))
      ) {
        visit(fragment.selectionSet.selections);
      }
    }
  };
  visit(selections);
  return byName;
}

type Scoped = { field: FieldNode; condition: string | undefined };

function scopedFields(selections: readonly SelectionNode[], fragments: Fragments): Scoped[] {
  const out: Scoped[] = [];
  const seenSpreads = new Set<string>();
  const visit = (list: readonly SelectionNode[], outer: string | undefined) => {
    for (const sel of list) {
      if (sel.kind === Kind.FIELD) {
        out.push({ field: sel, condition: outer });
        continue;
      }
      if (sel.kind === Kind.FRAGMENT_SPREAD) {
        if (seenSpreads.has(sel.name.value)) {
          continue;
        }
        seenSpreads.add(sel.name.value);
      }
      const fragment = sel.kind === Kind.FRAGMENT_SPREAD ? fragments[sel.name.value] : sel;
      if (fragment) {
        visit(fragment.selectionSet.selections, fragment.typeCondition?.name.value ?? outer);
      }
    }
  };
  visit(selections, undefined);
  return out;
}

function disjointTypes(a: string | undefined, b: string | undefined, schema: GraphQLSchema) {
  return (
    a != null &&
    b != null &&
    a !== b &&
    isObjectType(schema.getType(a)) &&
    isObjectType(schema.getType(b))
  );
}

/**
 * True when `a` and `b` cannot share a response name, because they or their children select
 * different fields or arguments under one name.
 */
export function fieldsConflict(
  a: FieldNode,
  b: FieldNode,
  schema: GraphQLSchema,
  fragments: Fragments,
): boolean {
  if (!sameField(a, b)) {
    return true;
  }
  if (!a.selectionSet || !b.selectionSet) {
    return false;
  }
  const others = new Map<string, Scoped[]>();
  for (const scoped of scopedFields(b.selectionSet.selections, fragments)) {
    const name = responseNameOf(scoped.field);
    const list = others.get(name);
    if (list) {
      list.push(scoped);
    } else {
      others.set(name, [scoped]);
    }
  }
  for (const { field, condition } of scopedFields(a.selectionSet.selections, fragments)) {
    for (const other of others.get(responseNameOf(field)) ?? []) {
      if (
        !disjointTypes(condition, other.condition, schema) &&
        fieldsConflict(field, other.field, schema, fragments)
      ) {
        return true;
      }
    }
  }
  return false;
}

/** True when `field` or any field below it has arguments. */
export function hasArgumentsDeep(field: FieldNode): boolean {
  if (field.arguments?.length) {
    return true;
  }
  return (
    field.selectionSet?.selections.some(sel =>
      sel.kind === Kind.FIELD
        ? hasArgumentsDeep(sel)
        : sel.kind === Kind.INLINE_FRAGMENT &&
          hasArgumentsDeep({ ...field, selectionSet: sel.selectionSet }),
    ) ?? false
  );
}

/** The key under which `dep` can join the fields in `byKey` without a conflict. */
export function compatibleKey(
  byKey: ReadonlyMap<string, FieldNode>,
  key: string,
  dep: FieldNode,
  schema: GraphQLSchema,
  fragments: Fragments,
): string {
  let candidate = key;
  for (let variant = 1; dep.selectionSet; variant++) {
    const existing = byKey.get(candidate);
    if (!existing || !fieldsConflict(existing, dep, schema, fragments)) {
      break;
    }
    candidate = `${key}#${variant}`;
  }
  return candidate;
}
