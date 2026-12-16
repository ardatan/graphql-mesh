import type { QueryPlannerOptions } from '@graphql-hive/router-query-planner';

/**
 * Options passed to every `new QueryPlanner(...)` used for Mesh vs Hive Router
 * QP node / plan comparisons (fold-gates, planning-large node sidecar).
 *
 * `entityReuse: true` matches Mesh stitch/backbone (on for queries) and the
 * bench Router QP path (`createUnifiedGraphHandler({ entityReuse: true })` /
 * `HIVE_ROUTER_RUNTIME_ENTITY_REUSE=1`). Cast through `QueryPlannerOptions`
 * because the published `@graphql-hive/router-query-planner` d.ts omits the
 * field while the N-API and `@graphql-hive/router-runtime` already pass it
 * through.
 */
export const ROUTER_QP_ENTITY_REUSE = true;

export const ROUTER_QP_OPTIONS = {
  entityReuse: ROUTER_QP_ENTITY_REUSE,
} as QueryPlannerOptions & { entityReuse: boolean };
