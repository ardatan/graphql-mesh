import {
  getNamedType,
  isAbstractType,
  isInterfaceType,
  isObjectType,
  isUnionType,
  Kind,
  type GraphQLInterfaceType,
  type GraphQLObjectType,
  type GraphQLSchema,
  type GraphQLUnionType,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import {
  fieldMapForComposite,
  subschemaDefinesTypeField,
  typeConditionAppliesToComposite,
  typePresentOnSubschema,
} from './abstract/availability.js';
import { fieldAvailableOnSubschema } from './ownership.js';
import { fieldNamesFromProvidesSelectionSet, isEntityMergedType } from './provides.js';
import { selectionSetOf } from './selection/setBasics.js';

/**
 * True when the field exists on the subschema AND any @requires deps are either
 * already provided or also available on the same hop. Fields like
 * `username @requires(fields: "name")` stay out of the root Fetch when `name`
 * is external - they become a later entity stage after the dep is fetched.
 */
export function fieldFetchableOnSubschema(
  stitchingInfo: StitchingInfo,
  subschema: Subschema,
  typeName: string,
  fieldName: string,
  providedFieldNames?: ReadonlySet<string>,
): boolean {
  if (!fieldAvailableOnSubschema(subschema, typeName, fieldName, providedFieldNames)) {
    return false;
  }
  if (fieldName === '__typename') {
    return true;
  }
  // Only enforce @requires bridges (merge.fields / computed). fieldNodesByField
  // also carries cross-key links (Book.upc -> id, Product.id -> upc) that must
  // NOT block reading a locally-owned key - Hive QP still fetches Book.upc
  // from A without id.
  const mergeField = subschema.merge?.[typeName]?.fields?.[fieldName];
  // Federation `@fromContext` always needs a later entity hop after the
  // ancestor context value exists (even in the same subgraph).
  if (mergeField?.contextArguments?.length) {
    return false;
  }
  if (!mergeField?.selectionSet && !mergeField?.computed) {
    return true;
  }
  const deps = stitchingInfo.fieldNodesByField?.[typeName]?.[fieldName];
  if (!deps?.length) {
    return true;
  }
  for (const dep of deps) {
    if (dep.name.value === fieldName) {
      continue;
    }
    if (providedFieldNames?.has(dep.name.value)) {
      continue;
    }
    if (!fieldAvailableOnSubschema(subschema, typeName, dep.name.value, providedFieldNames)) {
      return false;
    }
  }
  return true;
}

/** Origin of @provides on a parent field - used to expand type-conditioned provides. */
export type ProvidesOrigin = {
  parentTypeName: string;
  parentFieldName: string;
  /**
   * Current `@provides` selection set at this nesting level. Root origins look
   * this up from stitchingInfo; nested origins carry the subtree under the
   * parent provided field so deeper externals stay covered.
   */
  providedSelectionSet?: SelectionSetNode;
};

/**
 * Field names covered by `@provides` on a parent field for a given subschema.
 */
export function getProvidedFieldNames(
  stitchingInfo: StitchingInfo,
  parentTypeName: string,
  parentFieldName: string,
  subschema: Subschema,
  forTypeName?: string,
  schema?: GraphQLSchema,
): Set<string> {
  const provided =
    stitchingInfo.mergedTypes[parentTypeName]?.providedSelectionsByField?.get(subschema)?.[
      parentFieldName
    ];
  if (!provided) {
    return new Set();
  }
  return fieldNamesFromProvidesSelectionSet(provided, forTypeName, schema);
}

/**
 * Nested `@provides` coverage under `fieldName` in an origin's selection set
 * (e.g. Query.products provides `categories { id name subCategories { … } }`
 * → under `categories` the provided names are id/name/subCategories).
 *
 * When `forTypeName` is abstract (interface/union), also accept concrete
 * fragment arms that are possible types (`Media` matches `... on Book` /
 * `... on Magazine`) so direct `Media.publisher` still sees provided leaves.
 */
export function getNestedProvidesSelectionSet(
  origin: ProvidesOrigin | undefined,
  fieldName: string,
  /** When set, only take subtrees from unconditional / matching type fragments. */
  forTypeName?: string,
  schema?: GraphQLSchema,
): SelectionSetNode | undefined {
  const provided = origin?.providedSelectionSet;
  if (!provided) {
    return undefined;
  }
  const parentType =
    forTypeName != null && schema != null ? schema.getType(forTypeName) : undefined;
  const typeMatches = (activeType: string | null): boolean => {
    if (forTypeName == null) {
      return activeType == null;
    }
    if (activeType == null || activeType === forTypeName) {
      return true;
    }
    if (parentType == null || !isAbstractType(parentType) || schema == null) {
      return false;
    }
    const concrete = schema.getType(activeType);
    return isObjectType(concrete)
      ? schema.getPossibleTypes(parentType).some(pt => pt === concrete)
      : false;
  };
  const foundSelections: SelectionNode[] = [];
  const visit = (selections: readonly SelectionNode[], activeType: string | null) => {
    for (const sel of selections) {
      if (sel.kind === Kind.FIELD && sel.name.value === fieldName && sel.selectionSet) {
        if (typeMatches(activeType)) {
          foundSelections.push(...sel.selectionSet.selections);
        }
      } else if (sel.kind === Kind.INLINE_FRAGMENT && sel.selectionSet) {
        visit(sel.selectionSet.selections, sel.typeCondition?.name.value ?? activeType);
      }
    }
  };
  visit(provided.selections, null);
  if (!foundSelections.length) {
    return undefined;
  }
  return selectionSetOf(foundSelections);
}

/**
 * Whether `source` can supply the entity key required to hop to `target`
 * (same test the delegation planner uses for proxiable targets).
 */
export function sourceCanSupplyTargetEntityKey(
  merged: NonNullable<StitchingInfo['mergedTypes'][string]>,
  source: Subschema,
  target: Subschema,
): boolean {
  const entrySels = merged.entryPointSelectionSets?.get(target);
  if (entrySels != null && entrySels.length > 0) {
    return entrySels.some(ss =>
      sourceCanSupplyTargetSelectionSet(merged.typeName, source, target, ss),
    );
  }
  const selectionSet = merged.selectionSets.get(target);
  if (selectionSet == null) {
    return true;
  }
  return sourceCanSupplyTargetSelectionSet(merged.typeName, source, target, selectionSet);
}

/**
 * Whether `source` can supply the fields in `selectionSet` for a hop whose
 * typed arms are evaluated against the *target* entity type (lookup key), then
 * checked as plain fields on the source.
 */
export function sourceCanSupplyTargetSelectionSet(
  typeName: string,
  source: Subschema,
  target: Subschema,
  selectionSet: SelectionSetNode,
): boolean {
  const sourceType = source.transformedSchema.getType(typeName) ?? source.schema.getType(typeName);
  const targetType = target.transformedSchema.getType(typeName) ?? target.schema.getType(typeName);
  if (
    sourceType == null ||
    targetType == null ||
    (!isObjectType(sourceType) && !isInterfaceType(sourceType) && !isUnionType(sourceType)) ||
    (!isObjectType(targetType) && !isInterfaceType(targetType) && !isUnionType(targetType))
  ) {
    return false;
  }
  return hopSelectionSetAvailable(sourceType, targetType, selectionSet);
}

/**
 * Target decides which typed key arms apply; source must supply those fields.
 */
export function hopSelectionSetAvailable(
  sourceType: GraphQLObjectType | GraphQLInterfaceType | GraphQLUnionType,
  targetType: GraphQLObjectType | GraphQLInterfaceType | GraphQLUnionType,
  selectionSet: SelectionSetNode,
): boolean {
  const sourceFields = fieldMapForComposite(sourceType);
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FIELD) {
      const field = sourceFields[selection.name.value];
      if (field == null) {
        return false;
      }
      if (selection.selectionSet != null) {
        const sourceNested = getNamedType(field.type);
        if (
          !isObjectType(sourceNested) &&
          !isInterfaceType(sourceNested) &&
          !isUnionType(sourceNested)
        ) {
          return false;
        }
        // Target decides which nested type-condition arms apply; source must
        // supply the required fields on its own return type.
        const targetField = fieldMapForComposite(targetType)[selection.name.value];
        if (targetField == null) {
          return false;
        }
        const targetNested = getNamedType(targetField.type);
        if (
          !isObjectType(targetNested) &&
          !isInterfaceType(targetNested) &&
          !isUnionType(targetNested)
        ) {
          return false;
        }
        if (!hopSelectionSetAvailable(sourceNested, targetNested, selection.selectionSet)) {
          return false;
        }
      }
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      const condName = selection.typeCondition?.name.value;
      if (condName == null || typeConditionAppliesToComposite(targetType, condName)) {
        // Arm required by the target: source must supply its fields as if
        // unconditioned on the source entity type.
        if (!hopSelectionSetAvailable(sourceType, targetType, selection.selectionSet)) {
          return false;
        }
      }
    }
  }
  return true;
}

/**
 * Refine shareable-path candidates while descending `parentType.fieldName`.
 *
 * - Non-entity parents: keep `prev` narrowed to schemas that define the field
 *   (protects simple partial-union; do not re-expand).
 * - `uniqueFields`: keep locally resolvable incoming candidates; collapse to
 *   the registered owner only when no local candidate supplies the field.
 * - `nonUniqueFields` under an entity: re-expand to every shareable owner
 *   reachable from `prev` via continue-here or `_entities` targets that the
 *   source can key (q0/q1 `Container.wrapper` / `Wrapper.actions` → {A,B}).
 */
export function refinePathCandidates(
  stitchingInfo: StitchingInfo,
  parentTypeName: string,
  fieldName: string,
  prev: readonly Subschema[],
): Subschema[] {
  const merged = stitchingInfo.mergedTypes[parentTypeName];
  if (!isEntityMergedType(merged)) {
    if (!prev.length) {
      return [];
    }
    const withField = prev.filter(s => subschemaDefinesTypeField(s, parentTypeName, fieldName));
    return withField.length ? withField : [...prev];
  }
  const unique = merged.uniqueFields[fieldName];
  if (unique) {
    const local = prev.filter(s => subschemaDefinesTypeField(s, parentTypeName, fieldName));
    if (local.length) {
      return local;
    }
    return [unique];
  }
  const nonUnique = merged.nonUniqueFields[fieldName];
  if (!nonUnique?.length) {
    return prev.length ? [...prev] : [];
  }
  const next = new Set<Subschema>();
  for (const source of prev) {
    // Keep local resolvers even when they are absent from nonUniqueFields
    // (no merge config on that subgraph).
    if (
      nonUnique.includes(source) ||
      subschemaDefinesTypeField(source, parentTypeName, fieldName)
    ) {
      next.add(source);
    }
    for (const target of merged.targetSubschemas.get(source) ?? []) {
      if (nonUnique.includes(target) && sourceCanSupplyTargetEntityKey(merged, source, target)) {
        next.add(target);
      }
    }
  }
  if (next.size) {
    return [...next];
  }
  // No prior candidates (e.g. empty seed): fall back to all shareable owners.
  return [...nonUnique];
}

/**
 * True when `memberName` is a possible type of abstract parent `parentTypeName`
 * on this subgraph (union member or interface implementer). Falls back to
 * type presence when the parent is not abstract here.
 */
export function memberPresentUnderParentOnSubschema(
  subschema: Subschema,
  parentTypeName: string,
  memberName: string,
): boolean {
  const parent =
    subschema.transformedSchema.getType(parentTypeName) ?? subschema.schema.getType(parentTypeName);
  if (isUnionType(parent)) {
    return parent.getTypes().some(t => t.name === memberName);
  }
  if (isInterfaceType(parent)) {
    return subschema.transformedSchema.getPossibleTypes(parent).some(t => t.name === memberName);
  }
  return typePresentOnSubschema(subschema, memberName);
}

/**
 * True when every path candidate lists `memberName` under the named parent
 * abstract type (not merely that the type exists somewhere on the SDL).
 */
export function memberPresentOnAllCandidates(
  parentTypeName: string,
  memberName: string,
  candidates: readonly Subschema[],
): boolean {
  return (
    candidates.length > 0 &&
    candidates.every(s => memberPresentUnderParentOnSubschema(s, parentTypeName, memberName))
  );
}
