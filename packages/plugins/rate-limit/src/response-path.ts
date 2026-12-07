import type { DocumentNode, GraphQLField, GraphQLNamedOutputType, GraphQLSchema } from 'graphql';
import { getNamedType, getOperationAST, isAbstractType, isListType, isObjectType } from 'graphql';
import { getDefinedRootType } from '@graphql-tools/utils';

export function getResponsePath(
  schema: GraphQLSchema,
  document: DocumentNode,
  path: readonly (string | number)[],
  operationName?: string,
) {
  const responsePath: string[] = [];
  let node: any = document;
  const operation = getOperationAST(document, operationName);
  let type: GraphQLNamedOutputType = getDefinedRootType(schema, operation.operation);
  for (const part of path) {
    node = node[part];
    if (node?.kind === 'Field') {
      const fieldName = node.name.value;
      let field: GraphQLField<any, any>;
      if (isObjectType(type)) {
        field = type.getFields()[fieldName];
      } else if (isAbstractType(type)) {
        for (const possibleType of schema.getPossibleTypes(type)) {
          field = possibleType.getFields()[fieldName];
          if (field) {
            break;
          }
        }
      }
      if (isListType(field?.type)) {
        responsePath.push('@');
      }
      responsePath.push(node.alias?.value ?? fieldName);
      if (field?.type) {
        type = getNamedType(field.type);
      }
    }
  }
  return responsePath;
}
