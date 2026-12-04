---
'@graphql-mesh/fusion-composition': minor
'@graphql-mesh/fusion-runtime': minor
'@graphql-mesh/utils': minor
'@graphql-mesh/transport-neo4j': minor
---

Remove `@extraSchemaDefinitionDirective` and `_DirectiveExtensions` from Mesh composition and runtime.

### Why

Previously, Mesh parked `SCHEMA`-level directives (such as `@transport` and Connectors `@source`) onto `Query @extraSchemaDefinitionDirective(...)` before passing subgraphs into Federation composition, then lifted them back onto `schema` afterwards (and kept a runtime `restoreExtraDirectives` helper). That polluted printed subgraph SDL (`mesh-compose --subgraph` / `--subgraph-all`) with internal wrapper directives and required extra lift/restore machinery.

### What changed

- Mesh composition (`@graphql-mesh/fusion-composition`) now collects defined/linked `SCHEMA` directives per subgraph into an in-memory map before calling Federation composition, then stamps them directly onto the composed supergraph `schema` node before finalization.
- Removed `liftExtraSchemaDefinitionDirectives` from `@graphql-mesh/fusion-composition`, replaced `restoreExtraDirectives` in `@graphql-mesh/fusion-runtime` with a deprecated identity no-op (for compatibility with `@graphql-hive/gateway-runtime@3.0.0`), and removed `@extraSchemaDefinitionDirective` / `_DirectiveExtensions` from Mesh core spec/validation lists (`@graphql-mesh/utils`, `@graphql-mesh/transport-neo4j`).
- Composition rejects subgraph SDL that still applies `@extraSchemaDefinitionDirective` with a migration error that names the directive and points to the in-memory schema directive path (`SCHEMA` directives applied directly on `schema`), instead of composing without the packed `@transport` or `@source`. This also applies to subgraphs received by external composition (for example from Hive Console).
- Subgraph SDLs emitted by `mesh-compose --subgraph` / `--subgraph-all` now keep `@transport` and Connectors `@source` directly on `schema`. Final supergraphs continue to emit `@transport`, Connectors `@source`, and other `SCHEMA` directives on `schema`.

### Migration

Re-compose any pre-built supergraph or subgraph SDL files that still carry `@extraSchemaDefinitionDirective` on `Query` so `SCHEMA` directives live directly on `schema`:

```graphql
# Before
type Query @extraSchemaDefinitionDirective(directives: {
  transport: [{ subgraph: "geo", kind: "sql", location: "postgres://localhost/db" }]
}) {
  city(id: ID!): City
}

# After
schema @transport(subgraph: "geo", kind: "sql", location: "postgres://localhost/db") {
  query: Query
}
```
