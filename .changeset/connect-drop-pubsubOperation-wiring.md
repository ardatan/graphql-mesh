---
'@graphql-mesh/transport-connect': minor
'@graphql-mesh/utils': patch
'@omnigraph/json-schema': patch
'@omnigraph/openapi': patch
'@omnigraph/raml': patch
'@graphql-mesh/openapi': patch
'@graphql-mesh/json-schema': patch
'@graphql-mesh/raml': patch
'@graphql-mesh/runtime': patch
'@graphql-mesh/subgraph': patch
'@graphql-mesh/merger-stitching': patch
'@graphql-mesh/merger-bare': patch
'@graphql-mesh/config': patch
'@graphql-mesh/types': patch
---

Connect `processDirectives` no longer installs classic `subscribe` / `resolve` for `@pubsubOperation`, and `ProcessDirectiveArgs` no longer accepts `pubsub`. Mesh plans `@pubsubOperation` as a stitch Subscription hop via `context.pubsub`.

The Connect transport no longer depends on `@graphql-hive/pubsub`.

Mesh v0 subscriptions now reach the stitch planner through the stitching merger's schema-bound executor. Single-source bare merging switches to stitching when a source or additional type definitions declare a pubsub subscription. OpenAPI, JSON Schema, and RAML handlers no longer install classic subscribers. Query and Mutation execution, custom subscription resolvers, event errors, aliases, and iterator cancellation retain their behavior.

JSON Schema, OpenAPI, and RAML loaders retain pubsub directive metadata but no longer install pubsub subscription resolvers themselves. Run these subscriptions through Mesh or Gateway so the stitch backbone owns topic subscriptions and event execution. Direct Query and Mutation execution remains supported.

The shared pubsub resolver remains available to explicit subgraph wiring and legacy `additionalResolvers`, which still supply classic subscribers. Legacy additional subscription configuration forwards optional `selection` so payload mapping is preserved.

**Migration**

- Stop passing `pubsub` into Connect `processDirectives`.
- For a standalone executable Connect schema with `@pubsubOperation`, use `buildSubgraphSchema(schema, { pubsub })` / `wirePubSubDirectives`.
- Loader consumers that executed pubsub subscriptions directly on the returned schema must use Mesh or Gateway instead. Passing `pubsub` to a loader no longer installs subscription resolvers.
- No migration is needed for Mesh v0 `getMesh`. Subscription operations and pubsub topics are unchanged.
