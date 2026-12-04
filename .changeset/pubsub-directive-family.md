---
'@graphql-mesh/utils': minor
'@omnigraph/json-schema': minor
'@graphql-mesh/fusion-composition': minor
'@graphql-mesh/subgraph': minor
'@graphql-mesh/fusion-runtime': major
---

Move `@pubsubOperation` and `@pubsubPublish` from `core/v0.1` to their published `https://specs.graphql-mesh.dev/pubsub/v0.1` directive family with no backward compatibility for `core/v0.1` pubsub imports.

- `@graphql-mesh/utils`: Remove `@pubsubOperation` and `@pubsubPublish` from `MESH_CORE_DIRECTIVES` and `MESH_CORE_USAGE_NAMES`, export `MESH_PUBSUB_DIRECTIVES` and `MESH_PUBSUB_SPEC_URL`, validate `pubsub/v0.1` as its own family in `validateMeshDirectives`, and reject importing `@pubsubOperation` or `@pubsubPublish` from `core/v0.1` (array or single-string/object `import`, plain or aliased) in both strict and soft mode.
- `@omnigraph/json-schema`: Stamp `@pubsubOperation` (and `@pubsubPublish` when present) under `https://specs.graphql-mesh.dev/pubsub/v0.1` instead of `core/v0.1`. OpenAPI and RAML loaders emit through this loader and pick up the same link automatically.
- `@graphql-mesh/fusion-composition`: Exclude `MESH_PUBSUB_DIRECTIVES` from `importCustomDirectivesForComposition` auto-imports so unlinked pubsub directives are never folded into `core/v0.1`.
- `@graphql-mesh/subgraph`: Run `validateMeshDirectives` in soft mode in `buildSubgraphSchema` so `core/v0.1` pubsub imports fail with a clear migration error while `pubsub/v0.1` keeps wiring by directive name.
- `@graphql-mesh/fusion-runtime`: Validate Mesh `@link` URLs and reject `core/v0.1` pubsub imports in `getTransportEntryMapUsingFusionAndFederationDirectives` and `handleFederationSupergraph` (inlined via `assertValidMeshSpecLinks` so the package stays decoupled from unreleased `@graphql-mesh/utils` exports); wire `@pubsubPublish` from field directive metadata in `wrapExecutorWithPubsubPublish` even when lean join supergraphs omit the native `directive @pubsubPublish` definition.

### Migration

Re-stamp `@pubsubOperation` and `@pubsubPublish` with the `https://specs.graphql-mesh.dev/pubsub/v0.1` `@link` (re-compose older supergraphs and update hand-authored subgraphs and snapshots). Importing them from `core/v0.1` is now rejected in both compose and runtime paths:

```graphql
# Before
extend schema
  @link(
    url: "https://specs.graphql-mesh.dev/core/v0.1"
    import: ["@pubsubOperation", "@pubsubPublish"]
  )

# After
extend schema
  @link(
    url: "https://specs.graphql-mesh.dev/pubsub/v0.1"
    import: ["@pubsubOperation", "@pubsubPublish"]
  )
```
