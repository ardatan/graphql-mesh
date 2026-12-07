import type { GraphQLInputType, GraphQLSchema } from 'graphql';
import { isInputObjectType, isListType, isNonNullType } from 'graphql';
import { sanitizeNameForGraphQL } from '@graphql-mesh/utils';
import { asArray, getDirective } from '@graphql-tools/utils';

/**
 * Recover upstream JSON property names / oneOf shapes from GraphQL input values.
 *
 * When `useMeshResolveRootFieldExtension` is true (queryParams
 * `->jsonStringify()`), honor `@resolveRootField` on the field and any
 * `extensions.meshResolveRootField` fallback. Body selections bake remaps into
 * `http.body` separately, so the default path skips both sources to avoid
 * double-remapping after SDL round-trips that keep the directive.
 */
export function resolveDataByUnionInputType(
  data: any,
  type: GraphQLInputType,
  schema: GraphQLSchema,
  useMeshResolveRootFieldExtension = false,
): any {
  if (data) {
    if (isListType(type)) {
      return asArray(data).map(elem =>
        resolveDataByUnionInputType(elem, type.ofType, schema, useMeshResolveRootFieldExtension),
      );
    }
    if (isNonNullType(type)) {
      return resolveDataByUnionInputType(
        data,
        type.ofType,
        schema,
        useMeshResolveRootFieldExtension,
      );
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
            const resolvedData = resolveDataByUnionInputType(
              data[fieldName],
              field.type,
              schema,
              useMeshResolveRootFieldExtension,
            );
            return resolvedData;
          }
          const fieldData = data[fieldName];
          data[fieldName] = undefined;
          const fieldResolveRootFieldDirectives = useMeshResolveRootFieldExtension
            ? getDirective(schema, field, 'resolveRootField')
            : undefined;
          const fromExtension = useMeshResolveRootFieldExtension
            ? (field.extensions as { meshResolveRootField?: string } | undefined)
                ?.meshResolveRootField
            : undefined;
          const realFieldName =
            fieldResolveRootFieldDirectives?.[0]?.field || fromExtension || fieldName;
          data[realFieldName] = resolveDataByUnionInputType(
            fieldData,
            field.type,
            schema,
            useMeshResolveRootFieldExtension,
          );
        }
      }
    }
  }
  return data;
}
