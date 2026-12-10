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
  /**
   * When false, defer pushing path-qualified projection errors. A non-null miss
   * or path-needing projection error sets {@link missedNonNullField} so the
   * caller can re-project once and emit errors with locations. Response paths
   * are still built on the first pass for `resolveType` / function-field memo.
   */
  trackPaths: boolean;
  /** Set during a no-path walk when a second pass with paths is required. */
  missedNonNullField: boolean;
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
