---
'@graphql-mesh/cli': patch
'@graphql-mesh/compose-cli': patch
'@graphql-mesh/config': patch
'@graphql-mesh/graphql': patch
'@graphql-mesh/hive-external-composition': patch
'@graphql-mesh/merger-bare': patch
'@graphql-mesh/merger-stitching': patch
'@graphql-mesh/plugin-mock': patch
'@graphql-mesh/plugin-snapshot': patch
'@graphql-mesh/runtime': patch
'@graphql-mesh/supergraph': patch
'@graphql-mesh/transform-cache': patch
'@graphql-mesh/transform-extend': patch
'@graphql-mesh/transform-filter-schema': patch
'@graphql-mesh/transform-rate-limit': patch
'@graphql-mesh/transform-replace-field': patch
'@graphql-mesh/transform-resolvers-composition': patch
'@graphql-mesh/transport-mongo': patch
'@omnigraph/mongo': patch
'@omnigraph/neo4j': patch
'@omnigraph/protobuf': patch
---

Republish under the `latest` npm tag

The previous version was published under the `alpha` tag only, so `latest` still pointed to the
version before it. Its contents were correct. This release makes the same code available under
`latest`.
