---
'@graphql-mesh/merger-federation': major
'@graphql-mesh/config': major
'@graphql-mesh/http': minor
'@graphql-mesh/graphql': major
'@graphql-mesh/transform-type-merging': minor
'@graphql-mesh/fusion-composition': patch
'@graphql-mesh/fusion-runtime': minor
'@graphql-mesh/cli': minor
'@graphql-mesh/types': minor
'@graphql-mesh/runtime': minor
---

**Breaking (package removal):** `@graphql-mesh/merger-stitching` and `@graphql-mesh/merger-bare` packages are **removed**. Legacy Mesh uses `@graphql-mesh/merger-federation` (under-the-hood Supergraph). Configs that set `merger: bare`, `merger: stitching`, or their equivalent loader spellings (`merger-bare`, `merger-stitching`, `@graphql-mesh/merger-bare`, `@graphql-mesh/merger-stitching`) are accepted as aliases of `federation` with a warning, so existing configs keep loading without editing `merger`.

Sources compose into subgraphs via `composeSubgraphs` (like Mesh v2), then run through `handleFederationSupergraph` with in-process source executors for the Mesh UX path. Classic `stitchSchemas` is gone. Composition failures surface (no silent stitch fallback).

Compile-time builds (`mesh build` / `mesh dev`) compose and write `.mesh/supergraph.graphql` plus loadable `.mesh/supergraph.graphql.ts` / `.mesh/supergraph.graphql.js` (`export default /* GraphQL */ \`...\`;`, imported by the Mesh artifact as `./supergraph.graphql.js`; the dual ESM+CJS output gives `index.mjs` its own `supergraph.graphql.mjs`, with no `createBuiltHiveGateway`). Generated artifacts pass that imported SDL into `FederationMerger` (`MeshMergerOptions.supergraphSdl`) so runtime startups read the artifact directly instead of composing again; if the artifact is missing, `FederationMerger` composes at runtime as before. No custom `mesh://` transport.

User-facing APIs stay the same: `getMesh`, `createMeshHTTPHandler`, generated `createBuiltMeshHTTPHandler`, `.meshrc`. Default merger is `federation`. When the composed (or artifact) supergraph matches the served field set (`mesh.supergraphSdl`), `createMeshHTTPHandler` serves that supergraph through **Hive Gateway** (`@graphql-hive/gateway-runtime` `^3.0.0`, CLI `serve` surface unchanged). When there is no supergraph (single-source non-supergraph or `sources: []`), or when root-level transforms, `additionalTypeDefs`, or `additionalResolvers` augmented `mesh.schema` after composition so the supergraph would be stale, `createMeshHTTPHandler` serves the live executable `mesh.schema` through **Yoga** (`createYoga`), while keeping `schema.extensions.supergraphSdl` for artifacts.

The GraphQL HTTP handler no longer builds stitch `subschemaConfig.merge` via `getSubschemaForFederationWithTypeDefs`; entity planning uses Supergraph composition from subgraph SDL (`@key` / Fed `@link`). Prefer current omnigraph / compose loaders (`loadSqlSubgraph`, `loadGraphQLHTTPSubgraph`, etc.) for new work; v0 YAML handlers that already wrap those loaders (for example `postgraphile` -> `@omnigraph/sql`) stay valid.

`transform-type-merging` stamps Fed `@key(fields)` / Mesh `@merge(subgraph: ...)` (and Fed `@requires` for computed fields) instead of stitch `subschemaConfig.merge`. Selection sets keep the full field list (`sku locale`, nested selections). `types[].canonical` is rejected with an explicit error (stitch canonical is gone with the federation merger).

Existing legacy configs keep working under the federation merger: handler-provided `MeshSource.merge` (stitch `MergedTypeConfig`, including function-valued `argsFromKeys` / `key`) adds Fed `@key` from its selection sets (when the full nested selection resolves on a source) for composition and is applied to the matching subschema through the new optional `onSubschemaConfig` option of `handleFederationSupergraph` (`@graphql-mesh/fusion-runtime`) on both direct and HTTP execution; the same `Subscription` root field in several sources still loads and the last source wins, as with the stitching merger; wrapped and bare-renamed `@resolveTo(pubsubTopic)` subscriptions still route to the backbone; and a mesh with `sources: []` still builds from local `additionalTypeDefs` / `additionalResolvers`.

**Migration notes:**

- Config files using `merger: bare` or `merger: stitching` (or their package-name spellings) do not need edits; they are aliased to `federation`. Prefer omitting `merger` or setting `merger: federation` in new configs.
- Programmatic code importing `@graphql-mesh/merger-bare` or `@graphql-mesh/merger-stitching` directly must switch to `@graphql-mesh/merger-federation`.
- Multi-source configs that relied on `merger: bare` (`mergeSchemas`) to combine disjoint fields on the same non-root object type without a `@key` / entity lookup, or to pass non-GraphQL JavaScript objects across source resolvers in memory, cannot rely on implicit in-memory type merging under Federation composition. Callers that need fields from both sources on the same type need an entity key and lookup (`typeMerging`, `@key`, or handler `merge`) or another explicit relationship. Renaming a colliding type makes the types distinct and only fits when callers do not need a combined type.
- Remove `typeMerging.types[].canonical` or express preferred ownership through subgraph SDL / composition rules.
