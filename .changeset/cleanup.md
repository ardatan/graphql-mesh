---
'@omnigraph/json-schema': patch
'@omnigraph/openapi': patch
'@omnigraph/raml': patch
'@omnigraph/soap': patch
'@graphql-mesh/json-schema': patch
'@graphql-mesh/openapi': patch
'@graphql-mesh/raml': patch
'@graphql-mesh/json-selection': patch
'@graphql-mesh/subgraph': patch
'@graphql-mesh/transform-naming-convention': patch
'@graphql-mesh/transport-connect': patch
'@graphql-mesh/transport-mongo': patch
'@graphql-mesh/transport-sql': patch
'@graphql-mesh/fusion-runtime': patch
---

Remove unused loader pubsub options and deprecated helper exports.

Migration:
- JSON Schema, OpenAPI, and RAML loaders no longer accept `pubsub`. Pass PubSub to the Mesh or Gateway runtime. Loaders still keep pubsub directives and do not install subscription resolvers.
- Import `applySelection` from `@graphql-mesh/json-selection`. `@graphql-mesh/transport-connect/selection` is removed.
- Use `JSONSelectionExtras` instead of `ConnectSelectionExtras`.
- Use `BuildSubgraphTypeDefs` instead of `BuildSubgraphSchemaTypeDefs`.
- Use `buildDiscriminatorAbstractSpread` instead of `buildDiscriminatorTypenameSelection`.
- Use `withRenamedEnumDefaults` instead of `withRenamedEnumDefault`.
- Stop calling `collapseSingletonXmlArrays`. Connect XML results are normalized internally.
- Mongo `@mongo` directives should use `query` and `sort`. The deprecated `filter`, `where`, and `orderBy` arguments are removed.
- Use `planSelection` instead of `collectBelongsToJoins`, and `parseSqlDirectiveMappings` instead of `parseArgsAndSelection`. The deprecated SQL `encodeCursor` and `decodeCursor` helpers are removed.
- SOAP still re-exports `CONNECT_LINK_URL`, `ConnectDirective`, `LinkDirective`, and `SourceDirective`. Those definitions now come from `@graphql-mesh/transport-connect`.
- Mesh JSON Schema, OpenAPI, and RAML handlers still accept `pubsub` from Mesh handler options. They no longer forward it to the loaders.
- `restoreExtraDirectives` stays exported from `@graphql-mesh/fusion-runtime` and remains a no-op.
