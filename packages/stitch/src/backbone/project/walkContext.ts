import type { FragmentDefinitionNode, GraphQLSchema, OperationDefinitionNode } from 'graphql';
import type { ExecutionResult } from '@graphql-tools/utils';
import type { ProjectionPlan } from '../plan/projection/types.js';
import type { QueryPlanVariableCoercers } from '../plan/variableCoercers.js';

/** Shared bag for one `projectDataToOperation` walk. */
export type ProjectionWalkCtx = {
  schema: GraphQLSchema;
  fragments: Record<string, FragmentDefinitionNode>;
  /** Execute-coerced variable bag (reused; never re-wrapped). */
  variableValues: Record<string, any>;
  variableCoercers?: QueryPlanVariableCoercers;
  result: ExecutionResult;
  contextValue?: any;
  operation?: OperationDefinitionNode;
  executionRoot?: unknown;
  projection: ProjectionPlan;
  /**
   * When false, defer pushing path-qualified projection errors and skip building
   * response-path arrays (allocation cut). A non-null miss
   * or path-needing projection error sets {@link missedNonNullField} so the
   * caller can re-project once with paths for error locations.
   */
  trackPaths: boolean;
  /** Set during a no-path walk when a second pass with paths is required. */
  missedNonNullField: boolean;
  /**
   * Set when a function field or abstract callback would run without a response
   * path. The caller re-projects with paths before those callbacks run.
   */
  needsPathPass: boolean;
  /**
   * Memo of function-valued field invocations for this project walk (shared
   * across the optional second pass so methods are not called twice).
   */
  functionFieldCache: Map<string, { ok: true; value: any } | { ok: false; error: unknown }>;
  /**
   * When true (direct backbone executor), missing/null non-null fields null the
   * parent and emit path errors. When false (root-proxy), leave structure for
   * graphql-js completion to report the leaf path.
   */
  enforceNonNullMisses: boolean;
  /**
   * Direct backbone wire result: skip ExternalObject annotation copy and
   * non-enumerable extras. Leaf serialize and non-null error paths still run.
   */
  wireMode: boolean;
  /**
   * Wire path and plan has no `@resolveTo` / `@fromContext`: mutate execute
   * objects in place instead of allocating a fresh projection tree.
   */
  inPlaceWire: boolean;
};
