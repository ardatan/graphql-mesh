---
'@graphql-mesh/fusion-composition': minor
'@graphql-mesh/compose-cli': patch
---

Unify subgraph and supergraph composition validation inside `@graphql-mesh/fusion-composition` and validate `SCHEMA` directives that Mesh composition collects before Federation composition and stamps back onto the supergraph `schema` node.

- Export `validateAnnotatedSubgraphs` and `validateSupergraphSdl` from `@graphql-mesh/fusion-composition`, and call both inside `composeAnnotatedSubgraphs` so Mesh compose and Hive external composition run the same checks (Mesh `@link` spec versions, PubSub link placement, `@hoist.pathConfig` shape, SCHEMA-only `@transport` placement, Federation `@lookup`/`@is`/`@internal` rules, and supergraph `@merge`/`@resolveTo` checks).
- `@graphql-mesh/compose-cli` now re-exports `validateSupergraphSdl` from `@graphql-mesh/fusion-composition` and re-runs it in `run` only when `additionalTypeDefs` are merged after composition. `composeAnnotatedSubgraphs` accepts a `skipSupergraphValidation` option for callers that change the composed supergraph afterwards, and `@graphql-mesh/compose-cli` sets it when `additionalTypeDefs` are configured so a subgraph `@resolveTo` that the merge replaces is not rejected before the merge.
- The `@merge` `keyArg` check compares the first segment of a dotted path such as `input.id` with the field arguments, a non-PubSub `@resolveTo` without `sourceFieldName` fails composition instead of silently losing its binding, the SCHEMA-only `@transport` check also covers interface types and fields, and the `@hoist.pathConfig` array check applies only to `@hoist` imported from a Mesh `@link`, so a subgraph-defined `@hoist` directive is left alone.
- Raw Mesh `@transport` applications are validated before they are stripped, so values such as `@transport(kind: 42)` fail composition instead of being silently defaulted or dropped. This also applies to subgraphs received by external composition (for example from Hive Console), which never passed through `getAnnotatedSubgraphs`.
- Only Mesh `@transport`, Connectors `@source`, and directives whose own definition allows `SCHEMA` are collected. Linked directives that are not valid on `schema` (for example Federation `@key`) stay on the subgraph so composition reports them, instead of being stamped onto the supergraph without a definition. The unlinked `@source` fallback is narrowed to match the Connectors `@source(name: String!, http: SourceHTTP!)` signature so custom user `SCHEMA` directives named `@source` stay native.
- A non-repeatable custom `SCHEMA` directive applied by more than one subgraph, and an application whose arguments do not match the emitted definition (missing, unknown, duplicate, or wrongly typed arguments), fail composition with an error that names the subgraph and directive. Argument literals on custom `SCHEMA` directives are preserved as written, so an enum value such as `FAST` is not turned into the string `"FAST"`.
- Canonicalize `@composeDirective` references when Connectors `@connect` is imported under an alias (including aliased `@composeDirective` imports).

### Migration

No migration is required for consumers with valid subgraphs. Subgraphs published through `composeAnnotatedSubgraphs` or external composition that carry invalid Mesh directives, unsupported Mesh spec versions, invalid Federation `@lookup`/`@is`/`@internal` declarations, invalid `@merge`/`@resolveTo` directives, or conflicting `SCHEMA` directives will now fail composition with descriptive errors instead of producing an invalid supergraph.
