import type { FragmentDefinitionNode, GraphQLSchema } from 'graphql';
import type { ProjectionObjectPlan } from './types.js';

export type ProjectionBuildCtx = {
  schema: GraphQLSchema;
  fragments: Record<string, FragmentDefinitionNode>;
  /** Cache: `${parentTypeName}::${stableKey}` → plan (cycle / diamond reuse). */
  objectPlanCache: Map<string, ProjectionObjectPlan>;
  /** Building stack to break cycles. */
  building: Set<string>;
};
