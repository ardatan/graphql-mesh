---
'@graphql-mesh/fusion-composition': minor
'@graphql-mesh/compose-cli': patch
'@graphql-mesh/hive-external-composition': patch
---

Unify subgraph and supergraph composition validation inside `@graphql-mesh/fusion-composition` so Mesh compose and Hive external composition run the same checks.

- Export `validateAnnotatedSubgraphs` and `validateSupergraphSdl` from `@graphql-mesh/fusion-composition`, and call both inside `composeAnnotatedSubgraphs`.
- `@graphql-mesh/compose-cli` now re-exports `validateSupergraphSdl` from `@graphql-mesh/fusion-composition` and re-runs it in `run` only when `additionalTypeDefs` are merged after composition.
- `@graphql-mesh/hive-external-composition` automatically enforces Mesh `@link` spec versions, PubSub link placement, `@hoist.pathConfig` shape, SCHEMA-only `@transport` placement, Federation `@lookup`/`@is`/`@internal` rules, and supergraph `@merge`/`@resolveTo` checks via `composeAnnotatedSubgraphs`.
- Canonicalize `@composeDirective` references when Connectors `@connect` is imported under an alias (including aliased `@composeDirective` imports).
- Narrow the unlinked `@source` fallback in schema directive collection and Hive fallback URL inference to match the Connectors `@source(name: String!, http: SourceHTTP!)` signature, and prefer linked `@source` aliases over unlinked local `@source` directives when inferring a fallback join graph URL.

### Migration

No migration is required for consumers with valid subgraphs. Subgraphs published through `composeAnnotatedSubgraphs` or Hive external composition that carry invalid Mesh directives, unsupported Mesh spec versions, invalid Federation `@lookup`/`@is`/`@internal` declarations, or invalid `@merge`/`@resolveTo` directives will now fail composition with descriptive errors instead of silently producing an invalid supergraph.
