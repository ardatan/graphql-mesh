import {
  GraphQLSchema,
  isEnumType,
  isInterfaceType,
  isListType,
  isNonNullType,
  isObjectType,
  isScalarType,
  isUnionType,
  type GraphQLNamedType,
  type GraphQLOutputType,
} from 'graphql';

const LIST_SIZE = 2;

type NodeRec = { __typename: string; __index: number; [k: string]: unknown };

function unwrap(type: GraphQLOutputType): { named: GraphQLNamedType; list: boolean } {
  let t: GraphQLOutputType = type;
  if (isNonNullType(t)) t = t.ofType;
  let list = false;
  if (isListType(t)) {
    list = true;
    t = t.ofType;
    if (isNonNullType(t)) t = t.ofType;
  }
  return { named: t as GraphQLNamedType, list };
}

function possibleTypeNames(schema: GraphQLSchema, named: GraphQLNamedType): string[] {
  if (isUnionType(named)) return named.getTypes().map(t => t.name);
  if (isInterfaceType(named)) return schema.getImplementations(named).objects.map(o => o.name);
  return [];
}

function mockLeaf(named: GraphQLNamedType, field: string, index: number): unknown {
  if (isEnumType(named)) return named.getValues()[0]?.value;
  switch (named.name) {
    case 'ID':
      return String(index + 1);
    case 'Int':
      return (index + 1) * 7;
    case 'Float':
      return (index + 1) * 1.5;
    case 'Boolean':
      return index % 2 === 0;
    default:
      return `${field}-${index + 1}`;
  }
}

function mockValue(
  schema: GraphQLSchema,
  type: GraphQLOutputType,
  field: string,
  index: number,
  known?: Record<string, unknown>,
): unknown {
  const { named, list } = unwrap(type);
  if (list) {
    const types = possibleTypeNames(schema, named);
    const size = types.length ? Math.max(LIST_SIZE, types.length) : LIST_SIZE;
    return Array.from({ length: size }, (_, i) =>
      mockValue(schema, named as GraphQLOutputType, field, i),
    );
  }
  if (
    known &&
    field in known &&
    known[field] !== undefined &&
    (isScalarType(named) || isEnumType(named))
  ) {
    return known[field];
  }
  if (isObjectType(named) || isInterfaceType(named) || isUnionType(named)) {
    const types = possibleTypeNames(schema, named);
    const typename = types.length ? types[index % types.length]! : named.name;
    return { __typename: typename, __index: index };
  }
  return mockLeaf(named, field, index);
}

export function ensureQuery(sdl: string): string {
  if (/\btype Query\b/.test(sdl) || /\bextend type Query\b/.test(sdl)) return sdl;
  return `${sdl}\n\ntype Query { _noop: Boolean }\n`;
}

export function buildMockResolvers(schema: GraphQLSchema) {
  const resolvers: Record<string, any> = {};
  for (const named of Object.values(schema.getTypeMap())) {
    if (named.name.startsWith('__')) continue;
    if (isInterfaceType(named) || isUnionType(named)) {
      resolvers[named.name] = { __resolveType: (obj: NodeRec) => obj.__typename };
      continue;
    }
    if (!isObjectType(named) || named.name.startsWith('_')) continue;
    const fields: Record<string, any> = {};
    if (named.name !== 'Query') {
      fields.__resolveReference = (ref: Record<string, unknown>) => ({
        __typename: named.name,
        __index: 0,
        ...ref,
      });
    }
    for (const field of Object.values(named.getFields())) {
      if (field.name.startsWith('_')) continue;
      fields[field.name] = (parent: NodeRec | undefined) =>
        mockValue(schema, field.type, field.name, parent?.__index ?? 0, parent);
    }
    resolvers[named.name] = fields;
  }
  return resolvers;
}
