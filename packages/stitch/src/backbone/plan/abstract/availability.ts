import {
  isInterfaceType,
  isObjectType,
  isUnionType,
  type GraphQLInterfaceType,
  type GraphQLObjectType,
  type GraphQLOutputType,
  type GraphQLUnionType,
} from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';

export function typeConditionAppliesToComposite(
  type: GraphQLObjectType | GraphQLInterfaceType | GraphQLUnionType,
  typeConditionName: string,
): boolean {
  if (type.name === typeConditionName) {
    return true;
  }
  if (isObjectType(type)) {
    return type.getInterfaces().some(i => i.name === typeConditionName);
  }
  if (isInterfaceType(type)) {
    return false;
  }
  if (isUnionType(type)) {
    return type.getTypes().some(t => t.name === typeConditionName);
  }
  return false;
}

export function fieldMapForComposite(
  type: GraphQLObjectType | GraphQLInterfaceType | GraphQLUnionType,
): Record<string, { type: GraphQLOutputType }> {
  if (isUnionType(type)) {
    return Object.assign(Object.create(null), ...type.getTypes().map(member => member.getFields()));
  }
  return type.getFields();
}

export function subschemaDefinesTypeField(
  subschema: Subschema,
  typeName: string,
  fieldName: string,
): boolean {
  const t = subschema.transformedSchema.getType(typeName) ?? subschema.schema.getType(typeName);
  if (isObjectType(t) || isInterfaceType(t)) {
    return t.getFields()[fieldName] != null;
  }
  return false;
}

export function typePresentOnSubschema(subschema: Subschema, typeName: string): boolean {
  return (
    subschema.transformedSchema.getType(typeName) != null ||
    subschema.schema.getType(typeName) != null
  );
}
