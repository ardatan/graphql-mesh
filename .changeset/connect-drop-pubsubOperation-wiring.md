---
'@graphql-mesh/transport-connect': minor
'@graphql-mesh/utils': patch
'@omnigraph/json-schema': patch
'@graphql-mesh/openapi': patch
'@graphql-mesh/json-schema': patch
'@graphql-mesh/raml': patch
'@graphql-mesh/runtime': patch
'@graphql-mesh/subgraph': patch
---

Connect `processDirectives` no longer installs classic `subscribe` / `resolve` for `@pubsubOperation`, and `ProcessDirectiveArgs` no longer accepts `pubsub`. Gateway Mesh already plans `@pubsubOperation` as a stitch Subscription hop via `context.pubsub`.

Mesh v0 OpenAPI / JSON Schema / RAML handlers and `loadGraphQLSchemaFromJSONSchemas` now call `processPubSubOperationDirectives` from `@graphql-mesh/utils` after `processDirectives`. Standalone subgraphs keep using `buildSubgraphSchema({ pubsub })` / `wirePubSubDirectives`.

**Migration**

- Stop passing `pubsub` into Connect `processDirectives`.
- For a standalone executable Connect schema with `@pubsubOperation`, call `processPubSubOperationDirectives(schema, pubsub)` after `processDirectives`, or use `buildSubgraphSchema({ pubsub })` / `wirePubSubDirectives`.
