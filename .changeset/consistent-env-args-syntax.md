---
'@graphql-mesh/string-interpolation': minor
'@graphql-tools/stitch': minor
'@graphql-mesh/compose-cli': minor
'@graphql-mesh/fusion-composition': minor
'@graphql-mesh/transport-connect': minor
'@graphql-mesh/transport-sql': minor
'@graphql-mesh/transport-mongo': minor
'@graphql-mesh/transport-neo4j': minor
'@graphql-mesh/transport-thrift': minor
'@omnigraph/json-schema': minor
'@omnigraph/odata': minor
'@omnigraph/raml': minor
'@omnigraph/soap': minor
'@omnigraph/sql': minor
'@omnigraph/thrift': minor
---

Accept both `{env.*}` / `{args.*}` and `{$env.*}` / `{$args.*}` (plus `$env.*` / `$args.*` in binder DSLs) consistently across Mesh v2 directives, loaders, transports, and compose config without breaking existing configurations.

### What changed

- **`@graphql-mesh/string-interpolation`**: `stringInterpolator` now resolves `{$env.*}` and `{$args.*}` alongside `{env.*}` and `{args.*}` (while preserving exact property lookups if `$env` or `$args` exist on data), and `parseInterpolationStrings` extracts GraphQL arguments from both `{args.*}` and `{$args.*}`.
- **`@graphql-tools/stitch`, `@graphql-mesh/compose-cli`, and `@graphql-mesh/fusion-composition`**: `@resolveTo` planning and compose-time validation accept `{$args.*}` and `{$env.*}` in `sourceArgs` and `additionalArgs` alongside `{args.*}` and `{env.*}` (including after validation moved into fusion-composition). `loadGraphQLHTTPSubgraph` also interpolates `{env.*}` and `{$env.*}` in `schemaHeaders`.
- **`@graphql-mesh/transport-connect` and `@graphql-mesh/fusion-composition`**: `@connect` empty-string header checks, query-param union-input recovery, entity key rewrites (`rewriteArgsToThis`), and rename transforms handle both `{args.*}` and `{$args.*}` / `$args.*`.
- **`@graphql-mesh/transport-sql`, `@omnigraph/sql`, `@graphql-mesh/transport-mongo`, `@graphql-mesh/transport-neo4j`, and `@graphql-mesh/transport-thrift`**: `@transport(location:)` (and Neo4j auth fields) interpolate `{env.*}` and `{$env.*}` at runtime while loaders preserve templates on emitted SDL; `@sql` and `@mongo__*` binders also accept `$env.*`, `{$env.*}`, `{env.*}`, `{$args.*}`, and `{args.*}` (failing closed on missing `$env` filter predicates). Unset `$env` SQL endpoints/locations (whole-value or embedded) no longer fall back to another database URL when Mesh opens the client; supplied clients still skip unused location templates; templated sqlite locations carry the loader `cwd`; Neo4j auth and SQL locations only rewrite `{env.*}` / `{$env.*}` so literal braces stay intact; mongo whole-pipeline binders are only the bare `$args.pipeline` key, while keyed stages such as `$match: $args.pipeline` and `$limit: $args.take` keep working.
- **`@omnigraph/json-schema`, `@omnigraph/odata`, `@omnigraph/raml`, `@omnigraph/soap`, and `@omnigraph/thrift`**: JSON Schema operation paths/headers accept `{$args.*}` in addition to `{args.*}`; `schemaHeaders` and `source` interpolate both `{env.*}` and `{$env.*}`; SOAP `soapHeaders` accept `{env.*}`, `{$env.*}`, `$env.*`, `{args.*}`, `{$args.*}`, and `$args.*`.

### Migration

No breaking changes. Existing `{env.*}`, `{args.*}`, `{$env.*}`, `{$args.*}`, and `$args.*` configurations continue to work as before. Consumers can now use either `{env.*}` or `{$env.*}` and `{args.*}` or `{$args.*}` consistently across directives and loaders:

```graphql
# Before: @transport, @resolveTo, and @pubsubOperation only accepted {env.*} / {args.*}
schema @transport(kind: "http", subgraph: "Users", location: "{env.USERS_URL}") {
  query: Query
}

# After: {$env.*} and {$args.*} also work everywhere alongside the legacy forms
schema @transport(kind: "http", subgraph: "Users", location: "{$env.USERS_URL}") {
  query: Query
}
```
