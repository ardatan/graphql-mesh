import {
  isAbstractType,
  isInterfaceType,
  isObjectType,
  isUnionType,
  type GraphQLObjectType,
  type GraphQLSchema,
} from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';

/**
 * Concrete types that may appear under `parentTypeName` on this subgraph.
 * Mirrors Hive QP FetchGraph: interface parents only list subgraph implementers;
 * union parents list subgraph members (even if they don't implement a sibling
 * interface locally - e.g. Product -> Oven on A for `... on Node { id }`).
 */
export function concretesOnSubschema(
  subschema: Subschema,
  parentTypeName: string,
  gatewaySchema: GraphQLSchema,
): GraphQLObjectType[] {
  const subType =
    subschema.transformedSchema.getType(parentTypeName) ?? subschema.schema.getType(parentTypeName);
  if (isUnionType(subType)) {
    return subType.getTypes().filter(isObjectType);
  }
  if (isInterfaceType(subType)) {
    return subschema.transformedSchema.getPossibleTypes(subType).filter(isObjectType);
  }
  // Parent absent here (e.g. interface-object): fall back to gateway possibles
  // that physically exist on the subgraph.
  const gw = gatewaySchema.getType(parentTypeName);
  if (isAbstractType(gw)) {
    return gatewaySchema
      .getPossibleTypes(gw)
      .filter(
        c =>
          isObjectType(c) &&
          (subschema.transformedSchema.getType(c.name) != null ||
            subschema.schema.getType(c.name) != null),
      );
  }
  return [];
}

/**
 * Can `... on typeCondition` be spread under `parentTypeName` on this subgraph?
 */
export function canSpreadOnSubschema(
  subschema: Subschema,
  parentTypeName: string,
  typeCondition: string,
): boolean {
  if (typeCondition === parentTypeName) {
    return subschema.transformedSchema.getType(parentTypeName) != null;
  }
  const parent =
    subschema.transformedSchema.getType(parentTypeName) ?? subschema.schema.getType(parentTypeName);
  const cond =
    subschema.transformedSchema.getType(typeCondition) ?? subschema.schema.getType(typeCondition);
  if (!parent || !cond) {
    return false;
  }
  if (isObjectType(cond)) {
    if (isUnionType(parent)) {
      return parent.getTypes().some(t => t.name === typeCondition);
    }
    if (isInterfaceType(parent)) {
      return subschema.transformedSchema
        .getPossibleTypes(parent)
        .some(t => t.name === typeCondition);
    }
    return parentTypeName === typeCondition;
  }
  // Interface condition under union/interface: valid if the type exists; field
  // expansion rewrites to concretes.
  return isInterfaceType(cond) || isUnionType(cond);
}
