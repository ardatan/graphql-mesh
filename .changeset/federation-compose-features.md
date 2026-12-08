---
"@graphql-mesh/cache-redis": minor
"@graphql-mesh/cache-upstash-redis": minor
"@graphql-mesh/compose-cli": minor
"@graphql-mesh/fusion-composition": minor
"@graphql-mesh/fusion-runtime": patch
"@graphql-mesh/plugin-response-cache": minor
"@graphql-mesh/types": minor
"@graphql-mesh/utils": minor
"@graphql-tools/delegate": patch
"@graphql-tools/federation": minor
"@graphql-tools/stitch": minor
"@omnigraph/json-schema": minor
"@omnigraph/mongo": minor
"@omnigraph/neo4j": minor
"@omnigraph/odata": minor
"@omnigraph/protobuf": minor
"@omnigraph/soap": minor
"@omnigraph/sql": minor
"@omnigraph/thrift": minor
---

Federation compose and stitch features: @cacheTag, @fromContext, @lookup, and federation-ready loaders

### Why
Mesh Compose and the stitch backbone needed first-class support for newer Federation directives and loader SDL that is registry-ready without a second invent-imports pass.

### What changed
- @cacheTag (Federation v2.12 through v2.14 imports) is accepted in Mesh Compose, validated, and propagated to the supergraph as @join__directive plus the cacheTag @link. @graphql-mesh/plugin-response-cache and Redis / Upstash Redis caches honor the resulting tags.
- Federation @context / @fromContext (join v0.5 contextArguments) work on the stitch backbone: hidden subgraph arguments are reconstructed, entity hops group by context tuples, and contextual arguments stay off the public API schema.
- Compose semantic conventions prefer Federation Spec draft @lookup / @is / @internal on Query-reachable single-argument entity entry fields that return one object. List/batch and multi-argument hops keep Mesh @merge. Runtime still accepts hand-authored @merge and synthesizes stitching hop config from @lookup / @is.
- Loaders stamp Mesh @link + @composeDirective via importMeshDirectives in @graphql-mesh/utils so subgraphs are federation-ready at load time. Hand-written SDL gets a first-class Compose entry point.
- Federation transform config keys parse as Spec Schema Coordinates (Type or Type.field) via parseSchemaCoordinate.

### Migration
```graphql
extend schema @link(
  url: "https://specs.apollo.dev/federation/v2.12"
  import: ["@key", "@cacheTag"]
)

type Query {
  product(id: ID!): Product @cacheTag(format: "product-{$args.id}")
}
```

Import @lookup / @is where entry fields match the draft rules; keep @merge for batch and multi-argument hops. Prefer Spec coordinates (Query.fooById) in Federation transform config keys.
