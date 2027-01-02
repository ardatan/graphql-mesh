import {
  getNamedType,
  isAbstractType,
  isInterfaceType,
  isObjectType,
  type GraphQLNamedType,
  type GraphQLSchema,
} from 'graphql';
import { memoize1 } from '@graphql-tools/utils';

/** Whether a value of `type` can be the `Query` type of `schema`. */
export function mayBeQueryType(schema: GraphQLSchema, type: GraphQLNamedType): boolean {
  const queryType = schema.getQueryType();
  return (
    queryType != null &&
    (type === queryType || (isAbstractType(type) && schema.isSubType(type, queryType)))
  );
}

/** Types from which a `Query` object can be reached. */
export const typesReachingQuery = memoize1(function typesReachingQuery(
  schema: GraphQLSchema,
): ReadonlySet<GraphQLNamedType> {
  const reaching = new Set<GraphQLNamedType>();
  const queryType = schema.getQueryType();
  if (queryType == null) {
    return reaching;
  }
  const types = Object.values(schema.getTypeMap());
  const referrers = new Map<GraphQLNamedType, GraphQLNamedType[]>();
  const refer = (target: GraphQLNamedType, from: GraphQLNamedType) => {
    const list = referrers.get(target);
    if (list != null) {
      list.push(from);
    } else {
      referrers.set(target, [from]);
    }
  };
  for (const type of types) {
    if (isAbstractType(type)) {
      for (const member of schema.getPossibleTypes(type)) {
        refer(member, type);
      }
    }
    if (isObjectType(type) || isInterfaceType(type)) {
      for (const field of Object.values(type.getFields())) {
        refer(getNamedType(field.type), type);
      }
    }
  }
  const queue: GraphQLNamedType[] = [queryType];
  reaching.add(queryType);
  while (queue.length) {
    for (const from of referrers.get(queue.pop()!) ?? []) {
      if (!reaching.has(from)) {
        reaching.add(from);
        queue.push(from);
      }
    }
  }
  return reaching;
});

/** Schemas without such a field skip everything in this folder. */
export const schemaNestsQueryType = memoize1(function schemaNestsQueryType(
  schema: GraphQLSchema,
): boolean {
  const queryType = schema.getQueryType();
  return (
    queryType != null &&
    (typesReachingQuery(schema).size > 1 ||
      Object.values(queryType.getFields()).some(field => getNamedType(field.type) === queryType))
  );
});
