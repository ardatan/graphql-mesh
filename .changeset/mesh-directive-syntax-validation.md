---
'@graphql-mesh/utils': minor
'@graphql-mesh/fusion-composition': minor
---

Enforce compose-time Mesh directive syntax, location, argument, protocol `@link`, and binder expression validation in `validateMeshDirectives` and prevent protocol directives from being auto-imported into `core/v0.1`.

- `@graphql-mesh/utils`: Add modular validators (`mesh-directive-specs`, `mesh-binder-syntax`, `mesh-directive-arg-validators`) wired through `validateMeshDirectives` and `validateTransportArgs`:
  - Reject malformed `https://specs.graphql-mesh.dev/...` `@link` URLs and wrong-family directive imports (such as importing `@sql`, `@thrift__rpc`, `@protobuf__rpc`, or `@mongo__*` from `core/v0.1`).
  - Require the matching protocol `@link` (`sql/v0.1`, `mongo/v0.1`, `thrift/v0.1`, `protobuf/v0.1`, and `neo4j/v0.1` for `kind: "neo4j"` subgraphs) in strict mode when protocol directives are used (opt out with `requireProtocolLinkForUsages: false` or `soft: true`).
  - Validate `@transport(kind:)` against known Mesh transport kinds in strict mode (opt out or extend via `allowedTransportKinds`), reject empty `@transport(subgraph:)`, and validate `@transport(headers:)` `[name, value]` string pairs.
  - Validate allowed GraphQL locations across all schema coordinates (schema, objects, interfaces, unions, enums, enum values, scalars, inputs, fields, arguments, and input fields) for Mesh core, pubsub, protocol, and Neo4j directives while keeping Connectors `@source(http:)` untouched.
  - Validate required and typed directive arguments (`@sql`, `@thrift__rpc`, `@protobuf__rpc`, `@mongo__*`, `@pubsubOperation`, `@pubsubPublish`, `@hoist`, `@merge`, `@resolveTo`, Mesh `@source`/`@meshSource`, and Neo4j model directives).
  - Validate protocol binder expression syntax (`@sql` `where`/`set`/`selection`/`through`/planner binders, `@mongo__*` `query`/`set`/`selection`/`sort`/`pipeline`/pagination binders, `@thrift__rpc` `args`/`selection`/`throws`, and `@protobuf__rpc` `args`/`selection`).
- `@graphql-mesh/fusion-composition`: Exclude protocol directives (`@sql`, `@thrift__rpc`, `@protobuf__rpc`, `@mongo__*`, and Neo4j directives on `kind: "neo4j"` subgraphs) from `importCustomDirectivesForComposition` so unlinked protocol directives are not silently folded into `core/v0.1`.

### Migration

Hand-written subgraphs that use Mesh protocol directives or malformed directive syntax now fail during compose instead of failing later at gateway execution:

1. Add the matching protocol `@link` for every Mesh protocol directive family used in hand-authored SDL (`sql/v0.1`, `mongo/v0.1`, `thrift/v0.1`, `protobuf/v0.1`, or `neo4j/v0.1`):

```graphql
# Before (missing protocol @link and required @sql(kind:))
type Query {
  albums: [Album!]! @sql(table: "albums")
}

# After
extend schema
  @link(url: "https://specs.graphql-mesh.dev/sql/v0.1", import: ["@sql"])
  @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@transport"])
  @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@composeDirective"])
  @composeDirective(name: "@sql")
  @composeDirective(name: "@transport")

type Query {
  albums: [Album!]! @sql(table: "albums", kind: ROWS)
}
```

2. Ensure required directive arguments are supplied (for example, `@sql(table:, kind:)`, `@sql(kind: UPDATE, set:)`, `@thrift__rpc(function:, selection:)`, `@protobuf__rpc(method:, selection:)` where `""` is allowed for empty responses, `@mongo__*(collection:)`, and `@pubsubOperation/@pubsubPublish(pubsubTopic:)`).
3. Use a recognized `@transport(kind:)` value in compose (`connect`, `grpc`, `http`, `http-callback`, `mongo`, `neo4j`, `odata`, `protobuf`, `rest`, `soap`, `sql`, `thrift`, `ws`) or pass `allowedTransportKinds` when calling `validateMeshDirectives` directly for custom transports.
4. Fix any misplaced directive locations or malformed SQL, Mongo, Thrift, or Protobuf binder strings flagged by the error message.
