/**
 * Options passed to every `new QueryPlanner(...)` used for Mesh vs Hive Router
 * QP hop / plan comparisons (fold-gates, planning-large hop sidecar).
 *
 * `entityReuse: true` matches Mesh stitch/backbone (on for queries) and the
 * bench Router QP path (`createUnifiedGraphHandler({ entityReuse: true })` /
 * `HIVE_ROUTER_RUNTIME_ENTITY_REUSE=1`). Typed as an extension because the
 * published `@graphql-hive/router-query-planner` d.ts omits the field while the
 * N-API and `@graphql-hive/router-runtime` already pass it through.
 */
export const ROUTER_QP_ENTITY_REUSE = true;

export const ROUTER_QP_OPTIONS: { entityReuse: boolean } = {
  entityReuse: ROUTER_QP_ENTITY_REUSE,
};
