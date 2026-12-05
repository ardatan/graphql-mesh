---
'@graphql-mesh/fusion-composition': minor
---

Validate `SCHEMA` directives that Mesh composition collects before Federation composition and stamps back onto the supergraph `schema` node.

- Raw Mesh `@transport` applications are now validated before they are stripped, so values such as `@transport(kind: 42)` fail composition instead of being silently defaulted or dropped. This also applies to subgraphs received by external composition (for example from Hive Console), which never passed through `getAnnotatedSubgraphs`.
- Only Mesh `@transport`, Connectors `@source`, and directives whose own definition allows `SCHEMA` are collected. Linked directives that are not valid on `schema` (for example Federation `@key`) stay on the subgraph so composition reports them, instead of being stamped onto the supergraph without a definition.
- A non-repeatable custom `SCHEMA` directive applied by more than one subgraph, and an application whose arguments do not match the emitted definition (missing, unknown, or wrongly typed arguments), now fail composition with an error that names the subgraph and directive. Previously the stamped supergraph SDL was invalid.
- Argument literals on custom `SCHEMA` directives are preserved as written, so an enum value such as `FAST` is no longer turned into the string `"FAST"`.
- Raw Mesh `@transport` values are checked against the known Mesh transport kinds (`connect`, `grpc`, `http`, `http-callback`, `mongo`, `neo4j`, `odata`, `protobuf`, `rest`, `soap`, `sql`, `thrift`, `ws`), so a misspelled kind such as `"postgress"` fails composition and names the subgraph and directive. `@transport(subgraph:)` must be a non-empty string and `@transport(headers:)` entries must be `[name, value]` string pairs. Callers of `validateMeshDirectives` that use custom transports can pass `allowedTransportKinds` to extend the list or pass `false` to skip the check.
