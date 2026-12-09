import type {
  FragmentDefinitionNode,
  GraphQLNamedType,
  GraphQLObjectType,
  GraphQLSchema,
  OperationDefinitionNode,
} from 'graphql';
import type { ExecutionResult } from '@graphql-tools/utils';
import type { ProjectionPlan } from '../plan/projection/types.js';

/** Shared bag for one `projectDataToOperation` walk. */
export type ProjectionWalkCtx = {
  schema: GraphQLSchema;
  fragments: Record<string, FragmentDefinitionNode>;
  /** Execute-coerced variable bag (reused; never re-wrapped). */
  variableValues: Record<string, any>;
  variableDefaults?: Record<string, any>;
  result: ExecutionResult;
  contextValue?: any;
  operation?: OperationDefinitionNode;
  executionRoot?: unknown;
  projection: ProjectionPlan;
};
