import {
  getNamedType,
  Kind,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLObjectType,
  type GraphQLSchema,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import { fieldAvailableOnSubschema } from './ownership.js';
import { fieldFetchableOnSubschema } from './providesAndAvailability.js';
import { selectionSetOf } from './selection/setBasics.js';

export function selectionSetFromFieldNodes(fieldNodes: readonly FieldNode[]): SelectionSetNode {
  return selectionSetOf(fieldNodes);
}

/** True when every field in `selection` is present on `subschema` under type. */
export function selectionFullyLocalOnSubschema(
  subschema: Subschema,
  typeName: string,
  selection: SelectionNode,
  fragments: Record<string, FragmentDefinitionNode>,
): boolean {
  if (selection.kind === Kind.FIELD) {
    if (selection.name.value === '__typename') {
      return true;
    }
    if (!fieldAvailableOnSubschema(subschema, typeName, selection.name.value)) {
      return false;
    }
    if (!selection.selectionSet) {
      return true;
    }
    const type =
      subschema.transformedSchema.getType(typeName) ?? subschema.schema.getType(typeName);
    if (!type || !('getFields' in type)) {
      return false;
    }
    const field = (type as GraphQLObjectType).getFields()[selection.name.value];
    if (!field) {
      return false;
    }
    const nestedTypeName = getNamedType(field.type).name;
    return selection.selectionSet.selections.every(sel =>
      selectionFullyLocalOnSubschema(subschema, nestedTypeName, sel, fragments),
    );
  }
  if (selection.kind === Kind.INLINE_FRAGMENT) {
    const cond = selection.typeCondition?.name.value ?? typeName;
    if (
      subschema.transformedSchema.getType(cond) == null &&
      subschema.schema.getType(cond) == null
    ) {
      return false;
    }
    return selection.selectionSet.selections.every(sel =>
      selectionFullyLocalOnSubschema(subschema, cond, sel, fragments),
    );
  }
  if (selection.kind === Kind.FRAGMENT_SPREAD) {
    const fragment = fragments[selection.name.value];
    if (!fragment) {
      return false;
    }
    return selectionFullyLocalOnSubschema(
      subschema,
      fragment.typeCondition.name.value,
      {
        kind: Kind.INLINE_FRAGMENT,
        typeCondition: fragment.typeCondition,
        selectionSet: fragment.selectionSet,
      },
      fragments,
    );
  }
  return false;
}

/**
 * Keep only selections fetchable on `subschema`, recursively stripping nested
 * fields the subgraph does not own (e.g. ProductList key `products { id pid }`
 * on PRODUCTS -> `products { id }` - pid lives on LINK).
 */
export function filterSelectionTreeForSubschema(
  subschema: Subschema,
  typeName: string,
  selection: SelectionNode,
  stitchingInfo: StitchingInfo,
  gatewaySchema: GraphQLSchema,
  providedFieldNames?: ReadonlySet<string>,
): SelectionNode | null {
  if (selection.kind === Kind.FIELD) {
    if (selection.name.value === '__typename') {
      return selection;
    }
    if (
      !fieldFetchableOnSubschema(
        stitchingInfo,
        subschema,
        typeName,
        selection.name.value,
        providedFieldNames,
      )
    ) {
      return null;
    }
    if (!selection.selectionSet) {
      return selection;
    }
    const parent =
      subschema.transformedSchema.getType(typeName) ??
      subschema.schema.getType(typeName) ??
      gatewaySchema.getType(typeName);
    const field =
      parent && 'getFields' in parent
        ? (parent as GraphQLObjectType).getFields()[selection.name.value]
        : undefined;
    if (!field) {
      return null;
    }
    const nestedTypeName = getNamedType(field.type).name;
    const nested: SelectionNode[] = [];
    for (const sel of selection.selectionSet.selections) {
      const kept = filterSelectionTreeForSubschema(
        subschema,
        nestedTypeName,
        sel,
        stitchingInfo,
        gatewaySchema,
        undefined,
      );
      if (kept) {
        nested.push(kept);
      }
    }
    if (!nested.length) {
      return null;
    }
    return {
      ...selection,
      selectionSet: selectionSetOf(nested),
    };
  }
  if (selection.kind === Kind.INLINE_FRAGMENT) {
    const cond = selection.typeCondition?.name.value ?? typeName;
    if (
      subschema.transformedSchema.getType(cond) == null &&
      subschema.schema.getType(cond) == null
    ) {
      return null;
    }
    const nested: SelectionNode[] = [];
    for (const sel of selection.selectionSet.selections) {
      const kept = filterSelectionTreeForSubschema(
        subschema,
        cond,
        sel,
        stitchingInfo,
        gatewaySchema,
        providedFieldNames,
      );
      if (kept) {
        nested.push(kept);
      }
    }
    if (!nested.length) {
      return null;
    }
    return {
      ...selection,
      selectionSet: selectionSetOf(nested),
    };
  }
  return null;
}
