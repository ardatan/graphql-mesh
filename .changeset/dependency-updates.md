---
"@graphql-mesh/apollo-link": patch
"@graphql-mesh/cache-file": patch
"@graphql-mesh/cache-redis": patch
"@graphql-mesh/cache-upstash-redis": patch
"@graphql-mesh/cli": patch
"@graphql-mesh/compose-cli": patch
"@graphql-mesh/config": patch
"@graphql-mesh/cross-helpers": patch
"@graphql-mesh/fusion-composition": patch
"@graphql-mesh/fusion-runtime": patch
"@graphql-mesh/graphql": patch
"@graphql-mesh/grpc": patch
"@graphql-mesh/http": patch
"@graphql-mesh/incontext-sdk-codegen": patch
"@graphql-mesh/json-schema": patch
"@graphql-mesh/json-selection": patch
"@graphql-mesh/merger-bare": patch
"@graphql-mesh/merger-stitching": patch
"@graphql-mesh/migrate-config-cli": patch
"@graphql-mesh/mongoose": patch
"@graphql-mesh/mysql": patch
"@graphql-mesh/plugin-deduplicate-request": patch
"@graphql-mesh/plugin-hive": patch
"@graphql-mesh/plugin-http-cache": patch
"@graphql-mesh/plugin-http-details-extensions": patch
"@graphql-mesh/plugin-jit": patch
"@graphql-mesh/plugin-live-query": patch
"@graphql-mesh/plugin-mock": patch
"@graphql-mesh/plugin-newrelic": patch
"@graphql-mesh/plugin-operation-field-permissions": patch
"@graphql-mesh/plugin-rate-limit": patch
"@graphql-mesh/plugin-response-cache": patch
"@graphql-mesh/plugin-snapshot": patch
"@graphql-mesh/plugin-statsd": patch
"@graphql-mesh/postgraphile": patch
"@graphql-mesh/runtime": patch
"@graphql-mesh/soap": patch
"@graphql-mesh/store": patch
"@graphql-mesh/string-interpolation": patch
"@graphql-mesh/subgraph": patch
"@graphql-mesh/supergraph": patch
"@graphql-mesh/thrift": patch
"@graphql-mesh/transform-cache": patch
"@graphql-mesh/transform-encapsulate": patch
"@graphql-mesh/transform-extend": patch
"@graphql-mesh/transform-federation": patch
"@graphql-mesh/transform-filter-schema": patch
"@graphql-mesh/transform-hive": patch
"@graphql-mesh/transform-hoist-field": patch
"@graphql-mesh/transform-naming-convention": patch
"@graphql-mesh/transform-prefix": patch
"@graphql-mesh/transform-prune": patch
"@graphql-mesh/transform-rate-limit": patch
"@graphql-mesh/transform-rename": patch
"@graphql-mesh/transform-replace-field": patch
"@graphql-mesh/transform-resolvers-composition": patch
"@graphql-mesh/transform-transfer-schema": patch
"@graphql-mesh/transform-type-merging": patch
"@graphql-mesh/transport-common": patch
"@graphql-mesh/transport-connect": patch
"@graphql-mesh/transport-http": patch
"@graphql-mesh/transport-http-callback": patch
"@graphql-mesh/transport-mongo": patch
"@graphql-mesh/transport-neo4j": patch
"@graphql-mesh/transport-protobuf": patch
"@graphql-mesh/transport-sql": patch
"@graphql-mesh/transport-thrift": patch
"@graphql-mesh/transport-ws": patch
"@graphql-mesh/tuql": patch
"@graphql-mesh/types": patch
"@graphql-mesh/urql-exchange": patch
"@graphql-mesh/utils": patch
"@graphql-tools/batch-delegate": patch
"@graphql-tools/batch-execute": patch
"@graphql-tools/delegate": patch
"@graphql-tools/executor-common": patch
"@graphql-tools/executor-graphql-ws": patch
"@graphql-tools/executor-http": patch
"@graphql-tools/federation": patch
"@graphql-tools/stitch": patch
"@graphql-tools/stitching-directives": patch
"@graphql-tools/wrap": patch
"@omnigraph/json-schema": patch
"@omnigraph/mongo": patch
"@omnigraph/neo4j": patch
"@omnigraph/odata": patch
"@omnigraph/openapi": patch
"@omnigraph/protobuf": patch
"@omnigraph/raml": patch
"@omnigraph/soap": patch
"@omnigraph/sql": patch
"@omnigraph/thrift": patch
"json-machete": patch
---

Dependency updates consolidated for release

### Why
Many packages had pending dependency bumps (tools utils, drivers, and related peers). Consolidating them into one changeset keeps the release notes readable.

### What changed
Patch-level dependency updates across Mesh packages, GraphQL Tools packages used by Mesh, Omnigraph loaders, and json-machete. Notable entries include:
- Broader @graphql-tools/utils / related bumps already listed in the prior consolidated dependency changeset
- @graphql-mesh/cli: rimraf ^6.1.4, get-tsconfig ^4.14.6
- @graphql-mesh/json-selection: add @graphql-tools/utils and graphql ^16 || ^17 peer
- @graphql-mesh/migrate-config-cli: prettier ^3.10.2
- @graphql-mesh/plugin-rate-limit: add picomatch ^4.0.7
- @graphql-mesh/transport-connect: remove unused @graphql-hive/pubsub; add @graphql-hive/signal ^3.0.0
- Mongo packages: mongodb ^7.10.0
- Neo4j packages: neo4j-driver ^6.3.2
- @graphql-mesh/transport-sql: @dataplan/pg ^1.2.2

### Migration
No consumer API migration. Install updated packages with the usual workspace upgrade.
