import type { FragmentDefinitionNode, GraphQLSchema } from 'graphql';
import type { ProjectionObjectPlan, ProjectionSel } from './types.js';

export type ProjectionBuildCtx = {
  schema: GraphQLSchema;
  fragments: Record<string, FragmentDefinitionNode>;
  /** Cache: `${parentTypeName}::${stableKey}` → plan (cycle / diamond reuse). */
  objectPlanCache: Map<string, ProjectionObjectPlan>;
  /** Building stack to break cycles. */
  building: Set<string>;
  /**
   * Memoized fragment bodies: `${parentTypeName}::frag:${fragName}` → sels.
   * Spread gates stay on each wrapper; only the expanded body is shared.
   */
  fragmentBodyCache: Map<string, ProjectionSel[]>;
};
