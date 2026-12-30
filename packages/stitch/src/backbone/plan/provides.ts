import {
  doTypesOverlap,
  isAbstractType,
  isCompositeType,
  Kind,
  print,
  type FieldNode,
  type GraphQLSchema,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import type { StitchingInfo } from '@graphql-tools/delegate';

/**
 * Whether an active fragment type condition matches a `@provides` walk scoped
 * to `forTypeName` (omitted = unconditional only; exact match; or, when
 * `schema` is set, any overlap of the two types). `... on Book` matches `Media`
 * that has `Book`, and `... on Item` matches `Book` that implements `Item`.
 */
function providesTypeConditionMatches(
  activeType: string,
  forTypeName: string | undefined,
  schema?: GraphQLSchema,
): boolean {
  if (forTypeName == null) {
    return false;
  }
  if (activeType === forTypeName) {
    return true;
  }
  if (schema == null) {
    return false;
  }
  const forType = schema.getType(forTypeName);
  const conditionType = schema.getType(activeType);
  return (
    isCompositeType(forType) &&
    isCompositeType(conditionType) &&
    doTypesOverlap(schema, forType, conditionType)
  );
}

/**
 * Calls `onField` for each field that a `@provides` selection set covers for
 * `forTypeName`. A fragment is entered only when its type condition and every
 * condition around it match.
 */
export function forEachProvidedField(
  provided: SelectionSetNode,
  forTypeName: string | undefined,
  schema: GraphQLSchema | undefined,
  onField: (field: FieldNode) => void,
): void {
  const visit = (
    selections: readonly SelectionNode[],
    outer: string | null,
    shared?: readonly string[],
  ) => {
    for (const sel of selections) {
      if (sel.kind === Kind.FIELD) {
        onField(sel);
      } else if (sel.kind === Kind.INLINE_FRAGMENT && sel.selectionSet) {
        const condition = sel.typeCondition?.name.value;
        if (condition == null || condition === outer) {
          visit(sel.selectionSet.selections, outer, shared);
        } else if (!providesTypeConditionMatches(condition, forTypeName, schema)) {
          continue;
        } else if (outer == null || schema == null || forTypeName == null) {
          visit(sel.selectionSet.selections, condition);
        } else {
          // Each condition can overlap an abstract `forTypeName` on other types.
          const candidates =
            shared ?? objectTypeNames(schema, forTypeName, objectTypeNames(schema, outer));
          const next = objectTypeNames(schema, condition, candidates);
          if (next.length) {
            visit(sel.selectionSet.selections, condition, next);
          }
        }
      }
    }
  };
  visit(provided.selections, null);
}

/** The object types of `typeName`, limited to `among` when that is set. */
function objectTypeNames(
  schema: GraphQLSchema,
  typeName: string,
  among?: readonly string[],
): string[] {
  const type = schema.getType(typeName);
  const names = isAbstractType(type) ? schema.getPossibleTypes(type).map(t => t.name) : [typeName];
  return among ? names.filter(name => among.includes(name)) : names;
}

/**
 * Field names covered by a `@provides` selection set.
 *
 * - `forTypeName` omitted: only unconditional fields (e.g. `categories { id }`).
 * - `forTypeName` set: also fields under `... on forTypeName` (e.g. media
 *   provides `... on Book { title }` -> title when partitioning Book).
 * - When `forTypeName` is abstract and `schema` is set: also fields under
 *   concrete possible-type arms (`Media` matches `... on Book` / `Magazine`).
 * - When the field is inside several fragments, every condition must apply.
 */
export function fieldNamesFromProvidesSelectionSet(
  provided: SelectionSetNode,
  forTypeName?: string,
  schema?: GraphQLSchema,
): Set<string> {
  const names = new Set<string>();
  forEachProvidedField(provided, forTypeName, schema, field => {
    names.add(field.name.value);
  });
  return names;
}

const providesKeysBySchema = new WeakMap<
  GraphQLSchema,
  { keys: WeakMap<SelectionSetNode, number>; ids: Map<string, number> }
>();

/** A number that is the same for `@provides` selection sets with the same fields. */
export function providesSelectionKey(
  provided: SelectionSetNode | undefined,
  schema: GraphQLSchema,
): number {
  if (!provided) {
    return 0;
  }
  let cache = providesKeysBySchema.get(schema);
  if (!cache) {
    cache = { keys: new WeakMap(), ids: new Map() };
    providesKeysBySchema.set(schema, cache);
  }
  let key = cache.keys.get(provided);
  if (key == null) {
    const text = provided.selections
      .map(sel =>
        sel.kind === Kind.FIELD
          ? `${sel.name.value}:${providesSelectionKey(sel.selectionSet, schema)}`
          : sel.kind === Kind.INLINE_FRAGMENT
            ? `...${sel.typeCondition?.name.value ?? ''}:${providesSelectionKey(sel.selectionSet, schema)}`
            : print(sel),
      )
      .join(',');
    key = cache.ids.get(text);
    if (key == null) {
      key = cache.ids.size + 1;
      cache.ids.set(text, key);
    }
    cache.keys.set(provided, key);
  }
  return key;
}

/**
 * Names of the fields that `@provides` covers differently on `typeNames`, such
 * as `owner` in `... on Book { owner { nick } }` for `Book` and `Toy`.
 */
export function fieldsProvidedDifferently(
  provided: SelectionSetNode,
  typeNames: readonly string[],
  schema: GraphQLSchema,
): Set<string> {
  const names = new Set<string>();
  if (typeNames.length < 2 || provided.selections.every(sel => sel.kind === Kind.FIELD)) {
    return names;
  }
  const coverage = typeNames.map(typeName => {
    const byName = new Map<string, number[]>();
    forEachProvidedField(provided, typeName, schema, field => {
      const name = field.name.value;
      const entries = byName.get(name) ?? [];
      entries.push(providesSelectionKey(field.selectionSet, schema));
      byName.set(name, entries);
    });
    return byName;
  });
  const [first, ...rest] = coverage;
  if (first) {
    for (const other of rest) {
      for (const name of [...first.keys(), ...other.keys()]) {
        if (first.get(name)?.join() !== other.get(name)?.join()) {
          names.add(name);
        }
      }
    }
  }
  names.delete('__typename');
  return names;
}

/**
 * Entity-keyed merge info (has @key / entryPoints). Value types that are only
 * `@shareable` across subgraphs must not re-expand path candidates — that would
 * wrongly strip exclusives on simple `partial-union`.
 */
export function isEntityMergedType(
  merged: StitchingInfo['mergedTypes'][string] | undefined,
): boolean {
  if (merged == null) {
    return false;
  }
  return (merged.selectionSets?.size ?? 0) > 0 || (merged.entryPointSelectionSets?.size ?? 0) > 0;
}
