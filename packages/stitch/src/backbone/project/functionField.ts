import {
  getArgumentValues,
  GraphQLError,
  type FieldNode,
  type GraphQLOutputType,
  type GraphQLSchema,
} from 'graphql';
import { asGetArgumentValuesVariables } from '@graphql-tools/utils';

/** Resolve function-valued fields like defaultFieldResolver. */
export function resolveFunctionFieldValue(
  value: (...args: any[]) => any,
  fieldNodes: FieldNode[],
  fieldConfig: { args?: readonly any[]; type: GraphQLOutputType } | null | undefined,
  variableValues: Record<string, any>,
  parent: Record<string, any> | undefined,
  contextValue: any,
  schema: GraphQLSchema,
  responsePath: ReadonlyArray<string | number> | null,
): any {
  const fieldNode = fieldNodes[0];
  let args: Record<string, any> = {};
  if (fieldConfig && fieldNode) {
    try {
      args = getArgumentValues(
        fieldConfig as any,
        fieldNode,
        asGetArgumentValuesVariables(variableValues),
      );
    } catch {
      args = {};
    }
  }
  const info = {
    fieldName: fieldNode?.name.value ?? responsePath?.at(-1),
    fieldNodes,
    returnType: fieldConfig?.type,
    schema,
    variableValues,
    path: undefined,
  };
  try {
    return parent != null
      ? value.call(parent, args, contextValue, info)
      : value(args, contextValue, info);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new GraphQLError(message, {
      nodes: fieldNodes,
      path: responsePath?.length ? responsePath : undefined,
      originalError: err instanceof Error ? err : undefined,
    });
  }
}
