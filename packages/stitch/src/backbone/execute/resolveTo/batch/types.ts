import type { FieldNode, GraphQLNamedType, OperationTypeNode } from 'graphql';
import type { BackboneExecutionContext, QueryPlanBuildNode } from '../../../types.js';

export type ResolveToBatchParent = {
  parent: Record<string, any>;
  gatewayPaths: Array<Array<string | number>>;
};

export type BatchArgGroup = {
  extraArgs: Record<string, any>;
  keys: any[];
  identityToIndex: Map<string, number>;
  /** Parent indices into parentsWithPaths that share these extra args. */
  parentIndices: number[];
  /** Parallel to parentIndices: packed-key index, or -1 for null keys. */
  parentKeyIndex: number[];
};

export type ResolveToBatchNode = Extract<QueryPlanBuildNode, { kind: 'BatchFetchNode' }>;

export type ResolveToBatchRunContext = {
  node: ResolveToBatchNode;
  ctx: BackboneExecutionContext;
  parentsWithPaths: ResolveToBatchParent[];
  responseKey: string;
  keyField: string | undefined;
  keysArg: string | undefined;
  valueKeyField: string | undefined;
  listReturnType: boolean | undefined;
  resultPath: string | undefined;
  resultSelection: string | undefined;
  sourceField: FieldNode;
  sourceOperation: OperationTypeNode | undefined;
  sourceArgsJsonSelection: string | undefined;
  fieldArgs: Record<string, any>;
  declaringType: GraphQLNamedType | undefined | null;
  assignResolveToField: (parent: Record<string, any>, fieldValue: any) => void;
};
