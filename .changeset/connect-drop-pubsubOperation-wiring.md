---
'@graphql-mesh/transport-connect': minor
'@graphql-mesh/utils': patch
'@omnigraph/json-schema': patch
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

Connect `processDirectives` no longer installs classic `subscribe` / `resolve` for `@pubsubOperation`, and `ProcessDirectiveArgs` no longer accepts `pubsub`. Gateway Mesh already plans `@pubsubOperation` as a stitch Subscription hop via `context.pubsub`.

Remove the unused `@graphql-hive/pubsub` dependency from the Connect transport.

Mesh v0 subscriptions now reach the stitch planner through the stitching merger's schema-bound executor. Single-source bare merging switches to stitching when a source or additional type definitions declare a pubsub subscription. OpenAPI, JSON Schema, and RAML handlers no longer install classic subscribers. Query and Mutation execution, custom subscription resolvers, event errors, aliases, and iterator cancellation retain their behavior.

The standalone executable JSON Schema loader reuses `wirePubSubDirectives`, as standalone subgraphs already do, so it remains usable with graphql-js subscription execution.

Keep the shared pubsub resolver for standalone schemas and legacy `additionalResolvers`, which still need classic subscribers. Forward optional `selection` through legacy additional subscription configuration so payload mapping is preserved.

**Migration**

- Stop passing `pubsub` into Connect `processDirectives`.
- For a standalone executable Connect schema with `@pubsubOperation`, use `buildSubgraphSchema(schema, { pubsub })` / `wirePubSubDirectives`.
- No migration is needed for Mesh v0 `getMesh` or executable JSON Schema loader consumers. Subscription operations and pubsub topics are unchanged.
