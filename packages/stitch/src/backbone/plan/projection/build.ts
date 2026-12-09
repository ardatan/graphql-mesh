import type { FragmentDefinitionNode, GraphQLSchema, OperationDefinitionNode } from 'graphql';
import type { PlanCtx } from '../resolveTo/deps.js';
import { buildRootProjectionPlan } from './buildObject.js';
import type { ProjectionPlan } from './types.js';

/**
 * Build a response projection plan once during stitch plan build.
 * Uses the client operation/fragments (not planning inject aliases).
 * Explicit schema/fragments params — no module globals.
 */
export function buildProjectionPlan(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  fragments: Record<string, FragmentDefinitionNode>,
): ProjectionPlan {
  return {
    schema,
    root: buildRootProjectionPlan(schema, operation, fragments),
  };
}

/**
 * Build from a filled {@link PlanCtx}. Caller must pass the client operation
 * on planCtx (not a pubsub-injected planning document).
 */
export function buildProjectionPlanFromCtx(planCtx: PlanCtx): ProjectionPlan {
  return buildProjectionPlan(planCtx.schema, planCtx.operation, planCtx.fragments);
}
