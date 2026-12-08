import type { GraphQLInputType, GraphQLSchema } from 'graphql';
import { isInputObjectType, isListType, isNonNullType } from 'graphql';
import { sanitizeNameForGraphQL } from '@graphql-mesh/utils';
import { asArray, getDirective } from '@graphql-tools/utils';

/**
 * Recover `@oneOf` shapes from GraphQL input values (unwrap the selected branch).
 *
 * Upstream JSON property remaps are not applied here. Loader / hand-written
 * Connect selections bake remaps into `http.body` / `http.queryParams`
 * (e.g. `$args.foo { "min-price": min_price }->jsonStringify()`).
 */
export function resolveDataByUnionInputType(
  data: any,
  type: GraphQLInputType,
  schema: GraphQLSchema,
): any {
  if (data) {
    if (isListType(type)) {
      return asArray(data).map(elem => resolveDataByUnionInputType(elem, type.ofType, schema));
    }
    if (isNonNullType(type)) {
      return resolveDataByUnionInputType(data, type.ofType, schema);
    }
    if (isInputObjectType(type)) {
      const typeOneOfDirectives = getDirective(schema, type, 'oneOf');
      const isOneOf = typeOneOfDirectives?.length;
      const fieldMap = type.getFields();
      data = asArray(data)[0];
      for (const propertyName in data) {
        const fieldName = sanitizeNameForGraphQL(propertyName);
        const field = fieldMap[fieldName];
        if (field) {
          if (isOneOf) {
            return resolveDataByUnionInputType(data[fieldName], field.type, schema);
          }
          data[fieldName] = resolveDataByUnionInputType(data[fieldName], field.type, schema);
        }
      }
    }
  }
  return data;
}
