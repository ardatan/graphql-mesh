import {
  getNamedType,
  getNullableType,
  isAbstractType,
  isEnumType,
  isInterfaceType,
  isLeafType,
  isListType,
  isNonNullType,
  isObjectType,
  isUnionType,
  type GraphQLField,
  type GraphQLNamedType,
  type GraphQLOutputType,
  type GraphQLSchema,
} from 'graphql';
import type { ProjectionFieldTypeMeta, ProjectionTypeKind } from './types.js';

function typeKindOf(named: GraphQLNamedType | undefined): ProjectionTypeKind {
  if (named == null) {
    return 'unknown';
  }
  if (isEnumType(named)) {
    return 'enum';
  }
  if (isLeafType(named)) {
    return 'leaf';
  }
  if (isObjectType(named)) {
    return 'object';
  }
  if (isInterfaceType(named)) {
    return 'interface';
  }
  if (isUnionType(named)) {
    return 'union';
  }
  return 'unknown';
}

/** List-item nullability stack: index 0 is the outermost list's item. */
export function listItemNullableStack(outputType: GraphQLOutputType | undefined): boolean[] {
  const stack: boolean[] = [];
  let t: GraphQLOutputType | undefined = outputType;
  while (t != null) {
    if (isNonNullType(t)) {
      t = t.ofType as GraphQLOutputType;
      continue;
    }
    if (isListType(t)) {
      stack.push(!isNonNullType(t.ofType));
      t = getNullableType(t.ofType) as GraphQLOutputType;
      continue;
    }
    break;
  }
  return stack;
}

export function buildFieldTypeMeta(
  schema: GraphQLSchema,
  field: GraphQLField<any, any> | null | undefined,
  outputType?: GraphQLOutputType,
): ProjectionFieldTypeMeta {
  const type = outputType ?? field?.type;
  const named = type != null ? getNamedType(type) : undefined;
  const kind = typeKindOf(named);
  const meta: ProjectionFieldTypeMeta = {
    namedTypeName: named?.name,
    typeKind: kind,
    isNonNull: type != null && isNonNullType(type),
    listItemNullable: listItemNullableStack(type),
    outputType: type,
    fieldConfig: field ?? null,
  };
  if (kind === 'leaf' || kind === 'enum') {
    meta.leafType = named as ProjectionFieldTypeMeta['leafType'];
  }
  if (kind === 'interface' || kind === 'union') {
    if (named != null && isAbstractType(named)) {
      meta.abstractType = named;
      meta.possibleTypeNames = schema.getPossibleTypes(named).map(t => t.name);
    }
  }
  markCallbackPath(schema, meta);
  return meta;
}

/** Stamp {@link ProjectionFieldTypeMeta.callbackPath} from the abstract type. */
export function markCallbackPath(schema: GraphQLSchema, meta: ProjectionFieldTypeMeta): void {
  const abstractType = meta.abstractType;
  if (abstractType == null || !isAbstractType(abstractType)) {
    meta.callbackPath = false;
    return;
  }
  if (typeof abstractType.resolveType === 'function') {
    meta.callbackPath = true;
    return;
  }
  meta.callbackPath = schema
    .getPossibleTypes(abstractType)
    .some(candidate => typeof candidate.isTypeOf === 'function');
}

export function isCompositeTypeKind(kind: ProjectionTypeKind): boolean {
  return kind === 'object' || kind === 'interface' || kind === 'union';
}
