---
'@graphql-mesh/merger-federation': major
'@graphql-mesh/config': major
'@graphql-mesh/http': minor
'@graphql-mesh/graphql': major
'@graphql-mesh/transform-type-merging': minor
'@graphql-mesh/fusion-composition': patch
'@graphql-mesh/fusion-runtime': minor
'@graphql-mesh/cli': minor
---

**Breaking (package removal):** `@graphql-mesh/merger-stitching` and `@graphql-mesh/merger-bare` packages are **removed**. Legacy Mesh uses `@graphql-mesh/merger-federation` (under-the-hood Supergraph). Configs that set `merger: bare`, `merger: stitching`, or their equivalent loader spellings (`merger-bare`, `merger-stitching`, `@graphql-mesh/merger-bare`, `@graphql-mesh/merger-stitching`) are accepted as aliases of `federation` with a warning, so existing configs keep loading without editing `merger`.

Sources compose into subgraphs via `composeSubgraphs` (like Mesh v2), then run through `handleFederationSupergraph` with in-process source executors for the Mesh UX path. Classic `stitchSchemas` is gone. Composition failures surface (no silent stitch fallback).

The GraphQL HTTP handler no longer builds stitch `subschemaConfig.merge` via `getSubschemaForFederationWithTypeDefs`; entity planning uses Supergraph composition from subgraph SDL (`@key` / Fed `@link`). Prefer current omnigraph / compose loaders (`loadSqlSubgraph`, `loadGraphQLHTTPSubgraph`, etc.) for new work; v0 YAML handlers that already wrap those loaders (for example `postgraphile` -> `@omnigraph/sql`) stay valid.

User-facing APIs stay the same: `getMesh`, `createMeshHTTPHandler`, generated `createBuiltMeshHTTPHandler`, `.meshrc`. Default merger is `federation`. `createMeshHTTPHandler` always runs **Hive Gateway under the hood** (no direct `createYoga` path; CLI `serve` surface unchanged). Supergraph SDL drives federation planning when present; otherwise the executable Mesh schema is served via Gateway. `mesh build` / `mesh dev` also write `.mesh/supergraph.graphql` + loadable `.mesh/supergraph.graphql.ts` / `.mesh/supergraph.graphql.js` (`export default /* GraphQL */ \`...\`;`, imported by the Mesh artifact as `./supergraph.graphql.js`; the dual ESM+CJS output gives `index.mjs` its own `supergraph.graphql.mjs`, with no `createBuiltHiveGateway`). No custom `mesh://` transport.

`transform-type-merging` stamps Fed `@key(fields)` / Mesh `@merge(subgraph: ...)` (and Fed `@requires` for computed fields) instead of stitch `subschemaConfig.merge`. Selection sets keep the full field list (`sku locale`, nested selections). `types[].canonical` is rejected with an explicit error (stitch canonical is gone with the federation merger). Root-level transforms, `additionalTypeDefs`, or `additionalResolvers` after compose skip the under-the-hood Gateway HTTP path so the served field set matches `mesh.schema`.

Existing legacy configs keep working under the federation merger: handler-provided `MeshSource.merge` (stitch `MergedTypeConfig`, including function-valued `argsFromKeys` / `key`) adds Fed `@key` from its selection sets (when the full nested selection resolves on a source) for composition and is applied to the matching subschema through the new optional `onSubschemaConfig` option of `handleFederationSupergraph` (`@graphql-mesh/fusion-runtime`) on both direct and HTTP execution; the same `Subscription` root field in several sources still loads and the last source wins, as with the stitching merger; wrapped and bare-renamed `@resolveTo(pubsubTopic)` subscriptions still route to the backbone; and a mesh with `sources: []` still builds from local `additionalTypeDefs` / `additionalResolvers`.

**Migration notes:**

- Config files using `merger: bare` or `merger: stitching` (or their package-name spellings) do not need edits; they are aliased to `federation`. Prefer omitting `merger` or setting `merger: federation` in new configs.
- Programmatic code importing `@graphql-mesh/merger-bare` or `@graphql-mesh/merger-stitching` directly must switch to `@graphql-mesh/merger-federation`.
- Multi-source configs that relied on `merger: bare` (`mergeSchemas`) to combine disjoint fields on the same non-root object type without a `@key` / entity lookup, or to pass non-GraphQL JavaScript objects across source resolvers in memory, must add an entity key and lookup (`typeMerging` / `@key` / `merge`) or rename the colliding type so Federation composition can satisfy queries across subgraphs.
- Remove `typeMerging.types[].canonical` or express preferred ownership through subgraph SDL / composition rules.
