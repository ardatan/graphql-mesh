---
'@graphql-mesh/utils': minor
'@omnigraph/json-schema': minor
'@graphql-mesh/fusion-composition': minor
'@graphql-mesh/fusion-runtime': patch
---

Move `@pubsubOperation` and `@pubsubPublish` from `core/v0.1` to their published `https://specs.graphql-mesh.dev/pubsub/v0.1` directive family.

- `@graphql-mesh/utils`: Remove `@pubsubOperation` and `@pubsubPublish` from `MESH_CORE_DIRECTIVES` and `MESH_CORE_USAGE_NAMES`, export `MESH_PUBSUB_DIRECTIVES` and `MESH_PUBSUB_SPEC_URL`, validate `pubsub/v0.1` as its own family in `validateMeshDirectives`, and reject importing pubsub directives from `core/v0.1` in strict mode (soft mode remains permissive for runtime transports).
- `@omnigraph/json-schema`: Stamp `@pubsubOperation` (and `@pubsubPublish` when present) under `https://specs.graphql-mesh.dev/pubsub/v0.1` instead of `core/v0.1`. OpenAPI and RAML loaders emit through this loader and pick up the same link automatically.
- `@graphql-mesh/fusion-composition`: Exclude `MESH_PUBSUB_DIRECTIVES` from `importCustomDirectivesForComposition` auto-imports so unlinked pubsub directives are never folded into `core/v0.1`.
- `@graphql-mesh/fusion-runtime`: Wire `@pubsubPublish` from field directive metadata in `wrapExecutorWithPubsubPublish` even when lean join supergraphs omit the native `directive @pubsubPublish` definition.

### Migration

Update hand-authored subgraphs and snapshots that import `@pubsubOperation` or `@pubsubPublish` from `core/v0.1` to import them from `pubsub/v0.1` instead:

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
