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

Dependency updates consolidated for release. Future dependabot or changeset-bot per-package `*-dependencies.md` files should be folded into this file before the next release.

`@graphql-mesh/apollo-link`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-mesh/cache-file`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-mesh/cache-redis`: updated `@opentelemetry/api` from `^1.9.1` to `^1.10.0` (in `dependencies`)
`@graphql-mesh/cache-redis`: updated `ioredis` from `^5.11.1` to `^6.0.0` (in `dependencies`)
`@graphql-mesh/cache-redis`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-mesh/cache-upstash-redis`: updated `@upstash/redis` from `^1.41.0` to `^1.41.1` (in `dependencies`)
`@graphql-mesh/cache-upstash-redis`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-mesh/cli`: updated `@graphql-codegen/core` from `^6.2.0` to `^7.0.0` (in `dependencies`)
`@graphql-mesh/cli`: updated `@graphql-codegen/typed-document-node` from `^6.1.8` to `^8.0.0` (in `dependencies`)
`@graphql-mesh/cli`: updated `@graphql-codegen/typescript` from `^7.0.0` to `^7.0.1` (in `dependencies`)
`@graphql-mesh/cli`: updated `@graphql-codegen/typescript-generic-sdk` from `^5.0.1` to `^6.0.1` (in `dependencies`)
`@graphql-mesh/cli`: updated `@graphql-codegen/typescript-operations` from `^5.1.0` to `^7.0.3` (in `dependencies`)
`@graphql-mesh/cli`: updated `@graphql-codegen/typescript-resolvers` from `^5.1.8` to `^7.0.1` (in `dependencies`)
`@graphql-mesh/cli`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/cli`: updated `@graphql-yoga/render-graphiql` from `^6.1.0` to `^6.1.1` (in `dependencies`)
`@graphql-mesh/cli`: updated `cosmiconfig` from `^9.0.2` to `^10.0.1` (in `dependencies`)
`@graphql-mesh/cli`: updated `dotenv` from `^17.4.2` to `^18.0.10` (in `dependencies`)
`@graphql-mesh/cli`: updated `get-tsconfig` from `^4.14.1` to `^4.14.3` (in `dependencies`)
`@graphql-mesh/cli`: updated `graphql-ws` from `^6.2.1` to `^6.4.1` (in `dependencies`)
`@graphql-mesh/cli`: updated `graphql-yoga` from `^6.1.0` to `^6.1.1` (in `dependencies`)
`@graphql-mesh/cli`: updated `open` from `^7.4.2` to `^11.0.4` (in `dependencies`)
`@graphql-mesh/cli`: updated `typescript` from `^6.0.3` to `^7.0.2` (in `dependencies`)
`@graphql-mesh/cli`: updated `ws` from `^8.23.0` to `^8.23.1` (in `dependencies`)
`@graphql-mesh/cli`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-mesh/compose-cli`: updated `@commander-js/extra-typings` from `^15.0.0` to `^15.1.0` (in `dependencies`)
`@graphql-mesh/compose-cli`: updated `@graphql-hive/importer` from `^2.0.0` to `^3.0.0` (in `dependencies`)
`@graphql-mesh/compose-cli`: updated `@graphql-tools/code-file-loader` from `^9.1.2` to `^9.1.3` (in `dependencies`)
`@graphql-mesh/compose-cli`: updated `@graphql-tools/graphql-file-loader` from `^9.1.2` to `^9.1.3` (in `dependencies`)
`@graphql-mesh/compose-cli`: updated `@graphql-tools/load` from `^9.1.3` to `^9.1.4` (in `dependencies`)
`@graphql-mesh/compose-cli`: updated `@graphql-tools/schema` from `^11.0.9` to `^11.0.10` (in `dependencies`)
`@graphql-mesh/compose-cli`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/compose-cli`: updated `@whatwg-node/fetch` from `^0.10.6` to `^0.12.1` (in `dependencies`)
`@graphql-mesh/compose-cli`: updated `commander` from `^15.0.0` to `^15.1.0` (in `dependencies`)
`@graphql-mesh/compose-cli`: updated `dotenv` from `^17.4.2` to `^18.0.10` (in `dependencies`)

`@graphql-mesh/config`: updated `@envelop/core` from `^6.0.0` to `^6.0.1` (in `dependencies`)
`@graphql-mesh/config`: updated `@graphql-tools/code-file-loader` from `^9.1.2` to `^9.1.3` (in `dependencies`)
`@graphql-mesh/config`: updated `@graphql-tools/graphql-file-loader` from `^9.1.2` to `^9.1.3` (in `dependencies`)
`@graphql-mesh/config`: updated `@graphql-tools/load` from `^9.1.3` to `^9.1.4` (in `dependencies`)
`@graphql-mesh/config`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/config`: updated `@graphql-yoga/plugin-persisted-operations` from `^4.1.0` to `^4.1.1` (in `dependencies`)
`@graphql-mesh/config`: updated `@whatwg-node/fetch` from `^0.10.6` to `^0.12.1` (in `dependencies`)
`@graphql-mesh/config`: updated `graphql-yoga` from `^6.1.0` to `^6.1.1` (in `dependencies`)
`@graphql-mesh/config`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-mesh/cross-helpers`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-mesh/fusion-composition`: updated `@graphql-tools/schema` from `^11.0.9` to `^11.0.10` (in `dependencies`)
`@graphql-mesh/fusion-composition`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/fusion-composition`: updated `@theguild/federation-composition` from `^0.22.2` to `^0.27.0` (in `dependencies`)
`@graphql-mesh/fusion-composition`: updated `graphql-scalars` from `^1.23.0` to `^2.0.1` (in `dependencies`)
`@graphql-mesh/fusion-composition`: updated `minimatch` from `^11.0.8` to `^11.0.10` (in `dependencies`)
`@graphql-mesh/fusion-composition`: added `@graphql-mesh/string-interpolation` at `^0.5.18` (in `dependencies`)

`@graphql-mesh/fusion-runtime`: updated `@graphql-tools/executor` from `^4.1.9` to `^4.1.10` (in `dependencies`)
`@graphql-mesh/fusion-runtime`: updated `@graphql-tools/merge` from `^10.0.9` to `^10.0.10` (in `dependencies`)
`@graphql-mesh/fusion-runtime`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-mesh/graphql`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0` (in `dependencies`)
`@graphql-mesh/graphql`: updated `@graphql-tools/federation` from `^4.6.6` to `^5.0.0` (in `dependencies`)
`@graphql-mesh/graphql`: updated `@graphql-tools/merge` from `^10.0.9` to `^10.0.10` (in `dependencies`)
`@graphql-mesh/graphql`: updated `@graphql-tools/url-loader` from `^10.0.9` to `^10.0.10` (in `dependencies`)
`@graphql-mesh/graphql`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/graphql`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-mesh/grpc`: added `@graphql-mesh/transport-protobuf` at `^0.7.2` (in `dependencies`)
`@graphql-mesh/grpc`: added `@omnigraph/protobuf` at `^0.3.2` (in `dependencies`)
`@graphql-mesh/grpc`: removed `@graphql-mesh/transport-grpc` (was `^0.7.2`) (from `dependencies`)
`@graphql-mesh/grpc`: removed `@omnigraph/grpc` (was `^0.3.2`) (from `dependencies`)

`@graphql-mesh/http`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/http`: updated `@whatwg-node/server` from `^0.13.2` to `^0.13.3` (in `dependencies`)
`@graphql-mesh/http`: updated `graphql-yoga` from `^6.1.0` to `^6.1.1` (in `dependencies`)
`@graphql-mesh/http`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-mesh/incontext-sdk-codegen`: updated `@graphql-codegen/core` from `^6.2.0` to `^7.0.0` (in `dependencies`)
`@graphql-mesh/incontext-sdk-codegen`: updated `@graphql-codegen/plugin-helpers` from `^7.4.2` to `^8.0.0` (in `dependencies`)
`@graphql-mesh/incontext-sdk-codegen`: updated `@graphql-codegen/typescript` from `^7.0.0` to `^7.0.1` (in `dependencies`)
`@graphql-mesh/incontext-sdk-codegen`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/incontext-sdk-codegen`: updated `graphql-scalars` from `^1.25.0` to `^2.0.1` (in `dependencies`)
`@graphql-mesh/incontext-sdk-codegen`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-mesh/json-schema`: updated `@json-schema-tools/meta-schema` from `^1.7.5` to `^1.8.3` (in `dependencies`)
`@graphql-mesh/json-schema`: updated `graphql-compose` from `^9.3.0` to `^9.3.1` (in `dependencies`)
`@graphql-mesh/json-schema`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)
`@graphql-mesh/json-schema`: added `graphql-scalars` at `^2.0.1` (in `dependencies`)

`@graphql-mesh/merger-bare`: updated `@graphql-tools/schema` from `^11.0.9` to `^11.0.10` (in `dependencies`)
`@graphql-mesh/merger-bare`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-mesh/merger-stitching`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0` (in `dependencies`)
`@graphql-mesh/merger-stitching`: updated `@graphql-tools/schema` from `^11.0.9` to `^11.0.10` (in `dependencies`)
`@graphql-mesh/merger-stitching`: updated `@graphql-tools/stitch` from `^10.4.5` to `^11.0.0` (in `dependencies`)
`@graphql-mesh/merger-stitching`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-mesh/migrate-config-cli`: updated `prettier` from `^3.9.10` to `^3.10.1` (in `dependencies`)

`@graphql-mesh/mongoose`: updated `@graphql-hive/logger` from `previous` to `^2.0.0` (in `dependencies`)
`@graphql-mesh/mongoose`: updated `@graphql-hive/pubsub` from `previous` to `^3.0.0` (in `dependencies`)

`@graphql-mesh/mysql`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/mysql`: added `@omnigraph/sql` at `0.1.0` (in `dependencies`)
`@graphql-mesh/mysql`: removed `@omnigraph/mysql` (was `^0.12.3`) (from `dependencies`)

`@graphql-mesh/plugin-deduplicate-request`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-mesh/plugin-hive`: updated `@graphql-hive/yoga` from `^0.50.2` to `^0.51.0` (in `dependencies`)
`@graphql-mesh/plugin-hive`: updated `graphql-yoga` from `^6.1.0` to `^6.1.1` (in `dependencies`)
`@graphql-mesh/plugin-hive`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-mesh/plugin-http-cache`: updated `@whatwg-node/fetch` from `^0.10.6` to `^0.12.1` (in `dependencies`)

`@graphql-mesh/plugin-http-details-extensions`: updated `@envelop/core` from `^6.0.0` to `^6.0.1` (in `dependencies`)
`@graphql-mesh/plugin-http-details-extensions`: updated `@whatwg-node/fetch` from `^0.10.6` to `^0.12.1` (in `dependencies`)

`@graphql-mesh/plugin-jit`: updated `@envelop/core` from `^6.0.0` to `^6.0.1` (in `dependencies`)
`@graphql-mesh/plugin-jit`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-mesh/plugin-live-query`: updated `@envelop/core` from `^6.0.0` to `^6.0.1` (in `dependencies`)
`@graphql-mesh/plugin-live-query`: updated `@envelop/live-query` from `^11.0.0` to `^11.0.1` (in `dependencies`)
`@graphql-mesh/plugin-live-query`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-mesh/plugin-mock`: updated `@graphql-tools/executor` from `^4.1.9` to `^4.1.10` (in `dependencies`)
`@graphql-mesh/plugin-mock`: updated `@graphql-tools/mock` from `^10.1.4` to `^10.1.5` (in `dependencies`)
`@graphql-mesh/plugin-mock`: updated `@graphql-tools/schema` from `^11.0.9` to `^11.0.10` (in `dependencies`)
`@graphql-mesh/plugin-mock`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/plugin-mock`: updated `graphql-scalars` from `^1.22.4` to `^2.0.1` (in `dependencies`)
`@graphql-mesh/plugin-mock`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-mesh/plugin-newrelic`: updated `@envelop/core` from `^6.0.0` to `^6.0.1` (in `dependencies`)
`@graphql-mesh/plugin-newrelic`: updated `@envelop/newrelic` from `^11.0.0` to `^11.0.1` (in `dependencies`)
`@graphql-mesh/plugin-newrelic`: updated `graphql-yoga` from `^6.1.0` to `^6.1.1` (in `dependencies`)
`@graphql-mesh/plugin-newrelic`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-mesh/plugin-operation-field-permissions`: updated `@envelop/core` from `^6.0.0` to `^6.0.1` (in `dependencies`)
`@graphql-mesh/plugin-operation-field-permissions`: updated `@envelop/operation-field-permissions` from `^10.0.1` to `^10.0.2` (in `dependencies`)
`@graphql-mesh/plugin-operation-field-permissions`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-mesh/plugin-rate-limit`: updated `@envelop/rate-limiter` from `^11.0.0` to `^11.0.1` (in `dependencies`)
`@graphql-mesh/plugin-rate-limit`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/plugin-rate-limit`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-mesh/plugin-response-cache`: updated `@envelop/core` from `^6.0.0` to `^6.0.1` (in `dependencies`)
`@graphql-mesh/plugin-response-cache`: updated `@envelop/response-cache` from `^10.0.0` to `^10.0.1` (in `dependencies`)
`@graphql-mesh/plugin-response-cache`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/plugin-response-cache`: updated `@graphql-yoga/plugin-response-cache` from `^4.1.0` to `^4.1.1` (in `dependencies`)
`@graphql-mesh/plugin-response-cache`: updated `graphql-yoga` from `^6.1.0` to `^6.1.1` (in `dependencies`)
`@graphql-mesh/plugin-response-cache`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-mesh/plugin-snapshot`: updated `@whatwg-node/fetch` from `^0.10.6` to `^0.12.1` (in `dependencies`)
`@graphql-mesh/plugin-snapshot`: updated `minimatch` from `^11.0.8` to `^11.0.10` (in `dependencies`)
`@graphql-mesh/plugin-snapshot`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-mesh/plugin-statsd`: updated `@envelop/core` from `^6.0.0` to `^6.0.1` (in `dependencies`)
`@graphql-mesh/plugin-statsd`: updated `@envelop/statsd` from `^9.0.0` to `^9.0.1` (in `dependencies`)
`@graphql-mesh/plugin-statsd`: updated `hot-shots` from `^17.1.1` to `^18.0.2` (in `dependencies`)

`@graphql-mesh/postgraphile`: updated `@graphql-hive/logger` from `previous` to `^2.0.0` (in `dependencies`)
`@graphql-mesh/postgraphile`: updated `@graphql-hive/pubsub` from `previous` to `^3.0.0` (in `dependencies`)
`@graphql-mesh/postgraphile`: updated `@graphql-tools/delegate` from `previous` to `^13.0.0` (in `dependencies`)

`@graphql-mesh/runtime`: updated `@envelop/core` from `^6.0.0` to `^6.0.1` (in `dependencies`)
`@graphql-mesh/runtime`: updated `@envelop/extended-validation` from `^8.0.1` to `^8.0.2` (in `dependencies`)
`@graphql-mesh/runtime`: updated `@graphql-tools/batch-delegate` from `^10.1.7` to `^11.0.0` (in `dependencies`)
`@graphql-mesh/runtime`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0` (in `dependencies`)
`@graphql-mesh/runtime`: updated `@graphql-tools/executor` from `^4.1.9` to `^4.1.10` (in `dependencies`)
`@graphql-mesh/runtime`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/runtime`: updated `@graphql-tools/wrap` from `^11.2.5` to `^12.0.0` (in `dependencies`)
`@graphql-mesh/runtime`: updated `@whatwg-node/fetch` from `^0.10.6` to `^0.12.1` (in `dependencies`)
`@graphql-mesh/runtime`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-mesh/soap`: updated `@graphql-mesh/transport-common` from `^1.1.3` to `^2.0.0` (in `dependencies`)
`@graphql-mesh/soap`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/soap`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-mesh/store`: updated `@graphql-inspector/core` from `^7.1.3` to `^8.1.5` (in `dependencies`)
`@graphql-mesh/store`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/store`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-mesh/string-interpolation`: updated `dayjs` from `^1.11.21` to `^1.11.23` (in `dependencies`)

`@graphql-mesh/subgraph`: updated `@apollo/subgraph` from `^2.16.0` to `^2.17.0` (in `dependencies`)
`@graphql-mesh/subgraph`: updated `@graphql-hive/pubsub` from `^2.2.1` to `^3.0.0` (in `dependencies`)
`@graphql-mesh/subgraph`: updated `@graphql-tools/schema` from `^11.0.9` to `^11.0.10` (in `dependencies`)

`@graphql-mesh/supergraph`: updated `@graphql-tools/federation` from `^4.6.6` to `^5.0.0` (in `dependencies`)
`@graphql-mesh/supergraph`: updated `@graphql-tools/url-loader` from `^10.0.9` to `^10.0.10` (in `dependencies`)
`@graphql-mesh/supergraph`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/supergraph`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-mesh/thrift`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/thrift`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-mesh/transform-cache`: updated `@graphql-tools/resolvers-composition` from `^8.0.10` to `^8.0.11` (in `dependencies`)
`@graphql-mesh/transform-cache`: updated `@graphql-tools/schema` from `^11.0.9` to `^11.0.10` (in `dependencies`)
`@graphql-mesh/transform-cache`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/transform-cache`: updated `dayjs` from `^1.11.21` to `^1.11.23` (in `dependencies`)
`@graphql-mesh/transform-cache`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-mesh/transform-encapsulate`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0` (in `dependencies`)
`@graphql-mesh/transform-encapsulate`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/transform-encapsulate`: updated `@graphql-tools/wrap` from `^11.2.5` to `^12.0.0` (in `dependencies`)

`@graphql-mesh/transform-extend`: updated `@graphql-tools/code-file-loader` from `^9.1.2` to `^9.1.3` (in `dependencies`)
`@graphql-mesh/transform-extend`: updated `@graphql-tools/graphql-file-loader` from `^9.1.2` to `^9.1.3` (in `dependencies`)
`@graphql-mesh/transform-extend`: updated `@graphql-tools/load` from `^9.1.3` to `^9.1.4` (in `dependencies`)
`@graphql-mesh/transform-extend`: updated `@graphql-tools/schema` from `^11.0.9` to `^11.0.10` (in `dependencies`)
`@graphql-mesh/transform-extend`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/transform-extend`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-mesh/transform-federation`: updated `@apollo/subgraph` from `^2.16.0` to `^2.17.0` (in `dependencies`)
`@graphql-mesh/transform-federation`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0` (in `dependencies`)
`@graphql-mesh/transform-federation`: updated `@graphql-tools/stitching-directives` from `^4.1.7` to `^5.0.0` (in `dependencies`)
`@graphql-mesh/transform-federation`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-mesh/transform-filter-schema`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0` (in `dependencies`)
`@graphql-mesh/transform-filter-schema`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/transform-filter-schema`: updated `@graphql-tools/wrap` from `^11.2.5` to `^12.0.0` (in `dependencies`)
`@graphql-mesh/transform-filter-schema`: updated `minimatch` from `^11.0.8` to `^11.0.10` (in `dependencies`)

`@graphql-mesh/transform-hive`: updated `@graphql-hive/core` from `^0.24.0` to `^0.25.0` (in `dependencies`)
`@graphql-mesh/transform-hive`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0` (in `dependencies`)
`@graphql-mesh/transform-hive`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/transform-hive`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-mesh/transform-hoist-field`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0` (in `dependencies`)
`@graphql-mesh/transform-hoist-field`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/transform-hoist-field`: updated `@graphql-tools/wrap` from `^11.2.5` to `^12.0.0` (in `dependencies`)

`@graphql-mesh/transform-naming-convention`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0` (in `dependencies`)
`@graphql-mesh/transform-naming-convention`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/transform-naming-convention`: updated `@graphql-tools/wrap` from `^11.2.5` to `^12.0.0` (in `dependencies`)
`@graphql-mesh/transform-naming-convention`: updated `graphql-scalars` from `^1.22.4` to `^2.0.1` (in `dependencies`)

`@graphql-mesh/transform-prefix`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0` (in `dependencies`)
`@graphql-mesh/transform-prefix`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/transform-prefix`: updated `@graphql-tools/wrap` from `^11.2.5` to `^12.0.0` (in `dependencies`)
`@graphql-mesh/transform-prefix`: updated `graphql-scalars` from `^1.22.4` to `^2.0.1` (in `dependencies`)

`@graphql-mesh/transform-prune`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-mesh/transform-rate-limit`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/transform-rate-limit`: updated `minimatch` from `^11.0.8` to `^11.0.10` (in `dependencies`)
`@graphql-mesh/transform-rate-limit`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-mesh/transform-rename`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0` (in `dependencies`)
`@graphql-mesh/transform-rename`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/transform-rename`: updated `@graphql-tools/wrap` from `^11.2.5` to `^12.0.0` (in `dependencies`)
`@graphql-mesh/transform-rename`: updated `graphql-scalars` from `^1.22.4` to `^2.0.1` (in `dependencies`)

`@graphql-mesh/transform-replace-field`: updated `@graphql-tools/code-file-loader` from `^9.1.2` to `^9.1.3` (in `dependencies`)
`@graphql-mesh/transform-replace-field`: updated `@graphql-tools/graphql-file-loader` from `^9.1.2` to `^9.1.3` (in `dependencies`)
`@graphql-mesh/transform-replace-field`: updated `@graphql-tools/load` from `^9.1.3` to `^9.1.4` (in `dependencies`)
`@graphql-mesh/transform-replace-field`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-mesh/transform-resolvers-composition`: updated `@graphql-tools/resolvers-composition` from `^8.0.10` to `^8.0.11` (in `dependencies`)
`@graphql-mesh/transform-resolvers-composition`: updated `@graphql-tools/schema` from `^11.0.9` to `^11.0.10` (in `dependencies`)

`@graphql-mesh/transform-transfer-schema`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-mesh/transform-type-merging`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0` (in `dependencies`)
`@graphql-mesh/transform-type-merging`: updated `@graphql-tools/stitching-directives` from `^4.1.7` to `^5.0.0` (in `dependencies`)

`@graphql-mesh/transport-common`: updated `@graphql-tools/executor` from `^4.1.9` to `^4.1.10` (in `dependencies`)
`@graphql-mesh/transport-common`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-mesh/transport-connect`: updated `@apollo/subgraph` from `^2.16.0` to `^2.17.0` (in `dependencies`)
`@graphql-mesh/transport-connect`: updated `@graphql-mesh/transport-common` from `^1.1.3` to `^2.0.0` (in `dependencies`)
`@graphql-mesh/transport-connect`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/transport-connect`: updated `@whatwg-node/fetch` from `^0.10.6` to `^0.12.1` (in `dependencies`)
`@graphql-mesh/transport-connect`: updated `fast-xml-parser` from `^5.10.1` to `^5.12.1` (in `dependencies`)
`@graphql-mesh/transport-connect`: updated `graphql-scalars` from `^1.22.4` to `^2.0.1` (in `dependencies`)
`@graphql-mesh/transport-connect`: updated `qs` from `^6.16.1` to `^6.17.1` (in `dependencies`)
`@graphql-mesh/transport-connect`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)
`@graphql-mesh/transport-connect`: added `dataloader` at `^2.2.2` (in `dependencies`)
`@graphql-mesh/transport-connect`: added `http-string-parser` at `^0.0.6` (in `dependencies`)
`@graphql-mesh/transport-connect`: added `json-machete` at `^0.97.8` (in `dependencies`)
`@graphql-mesh/transport-connect`: added `pascal-case` at `^3.1.2` (in `dependencies`)
`@graphql-mesh/transport-connect`: removed `url-join` (was `6.0.0`) (from `dependencies`)

`@graphql-mesh/transport-http`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-mesh/transport-http-callback`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-mesh/transport-mongo`: updated `@graphql-mesh/transport-common` from `^1.1.3` to `^2.0.0` (in `dependencies`)
`@graphql-mesh/transport-mongo`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/transport-mongo`: updated `mongodb` from `^7.0.0` to `^7.9.1` (in `dependencies`)
`@graphql-mesh/transport-mongo`: added `@graphql-mesh/string-interpolation` at `^0.5.18` (in `dependencies`)

`@graphql-mesh/transport-neo4j`: updated `@graphql-mesh/transport-common` from `^1.1.3` to `^2.0.0` (in `dependencies`)
`@graphql-mesh/transport-neo4j`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0` (in `dependencies`)
`@graphql-mesh/transport-neo4j`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/transport-neo4j`: updated `@neo4j/graphql` from `^7.6.7` to `^7.6.8` (in `dependencies`)
`@graphql-mesh/transport-neo4j`: updated `neo4j-driver` from `^6.2.0` to `^6.3.0` (in `dependencies`)
`@graphql-mesh/transport-neo4j`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)
`@graphql-mesh/transport-neo4j`: added `@graphql-mesh/string-interpolation` at `^0.5.18` (in `dependencies`)
`@graphql-mesh/transport-neo4j`: added `@graphql-mesh/utils` at `^0.107.3` (in `dependencies`)

`@graphql-mesh/transport-protobuf`: updated `@apollo/subgraph` from `^2.16.0` to `^2.17.0` (in `dependencies`)
`@graphql-mesh/transport-protobuf`: updated `@graphql-mesh/transport-common` from `^1.1.3` to `^2.0.0` (in `dependencies`)
`@graphql-mesh/transport-protobuf`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/transport-protobuf`: updated `@grpc/grpc-js` from `^1.14.5` to `^1.14.7` (in `dependencies`)
`@graphql-mesh/transport-protobuf`: updated `graphql-scalars` from `^1.22.4` to `^2.0.1` (in `dependencies`)
`@graphql-mesh/transport-protobuf`: updated `protobufjs` from `^7.6.5` to `^8.8.1` (in `dependencies`)
`@graphql-mesh/transport-protobuf`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)
`@graphql-mesh/transport-protobuf`: added `@whatwg-node/fetch` at `^0.12.1` (in `dependencies`)

`@graphql-mesh/transport-sql`: updated `@apollo/subgraph` from `^2.16.0` to `^2.17.0` (in `dependencies`)
`@graphql-mesh/transport-sql`: updated `@graphql-mesh/transport-common` from `^1.1.3` to `^2.0.0` (in `dependencies`)
`@graphql-mesh/transport-sql`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/transport-sql`: updated `graphile-config` from `^0.0.1-beta.14` to `^1.1.2` (in `dependencies`)
`@graphql-mesh/transport-sql`: added `@graphql-mesh/string-interpolation` at `^0.5.18` (in `dependencies`)
`@graphql-mesh/transport-sql`: updated `mysql2` from `^3.14.0` to `^3.26.0` (in `dependencies`)

`@graphql-mesh/transport-thrift`: updated `@graphql-mesh/transport-common` from `^1.1.3` to `^2.0.0` (in `dependencies`)
`@graphql-mesh/transport-thrift`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-mesh/transport-ws`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-mesh/tuql`: removed `@omnigraph/sqlite` (from `dependencies`)
`@graphql-mesh/tuql`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)
`@graphql-mesh/tuql`: added `tuql` at `^1.7.0` (in `optionalDependencies`)

`@graphql-mesh/types`: updated `@graphql-tools/batch-delegate` from `^10.1.7` to `^11.0.0` (in `dependencies`)
`@graphql-mesh/types`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0` (in `dependencies`)
`@graphql-mesh/types`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-mesh/urql-exchange`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-mesh/utils`: updated `@envelop/instrumentation` from `^2.0.0` to `^2.0.1` (in `dependencies`)
`@graphql-mesh/utils`: updated `@graphql-tools/batch-delegate` from `^10.1.7` to `^11.0.0` (in `dependencies`)
`@graphql-mesh/utils`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0` (in `dependencies`)
`@graphql-mesh/utils`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@graphql-mesh/utils`: updated `@graphql-tools/wrap` from `^11.2.5` to `^12.0.0` (in `dependencies`)
`@graphql-mesh/utils`: updated `@whatwg-node/fetch` from `^0.10.6` to `^0.12.1` (in `dependencies`)
`@graphql-mesh/utils`: updated `js-yaml` from `^4.3.2` to `^5.2.3` (in `dependencies`)
`@graphql-mesh/utils`: updated `tiny-lru` from `^13.0.0` to `^13.1.1` (in `dependencies`)
`@graphql-mesh/utils`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@graphql-tools/batch-delegate`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-tools/batch-execute`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-tools/delegate`: updated `@graphql-tools/executor` from `^4.1.9` to `^4.1.10` (in `dependencies`)
`@graphql-tools/delegate`: updated `@graphql-tools/schema` from `^11.0.9` to `^11.0.10` (in `dependencies`)
`@graphql-tools/delegate`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-tools/executor-common`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-tools/executor-graphql-ws`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-tools/executor-http`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-tools/federation`: updated `@graphql-tools/executor` from `^4.1.9` to `^4.1.10` (in `dependencies`)
`@graphql-tools/federation`: updated `@graphql-tools/merge` from `^10.0.9` to `^10.0.10` (in `dependencies`)
`@graphql-tools/federation`: updated `@graphql-tools/schema` from `^11.0.9` to `^11.0.10` (in `dependencies`)
`@graphql-tools/federation`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-tools/stitch`: updated `@graphql-tools/executor` from `^4.1.9` to `^4.1.10` (in `dependencies`)
`@graphql-tools/stitch`: updated `@graphql-tools/merge` from `^10.0.9` to `^10.0.10` (in `dependencies`)
`@graphql-tools/stitch`: updated `@graphql-tools/schema` from `^11.0.9` to `^11.0.10` (in `dependencies`)
`@graphql-tools/stitch`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-tools/stitching-directives`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@graphql-tools/wrap`: updated `@graphql-tools/schema` from `^11.0.9` to `^11.0.10` (in `dependencies`)
`@graphql-tools/wrap`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

`@omnigraph/json-schema`: updated `@graphql-mesh/transport-common` from `^1.1.3` to `^2.0.0` (in `dependencies`)
`@omnigraph/json-schema`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0` (in `dependencies`)
`@omnigraph/json-schema`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@omnigraph/json-schema`: updated `@json-schema-tools/meta-schema` from `^1.7.5` to `^1.8.3` (in `dependencies`)
`@omnigraph/json-schema`: updated `@whatwg-node/fetch` from `^0.10.6` to `^0.12.1` (in `dependencies`)
`@omnigraph/json-schema`: updated `graphql-compose` from `^9.3.0` to `^9.3.1` (in `dependencies`)
`@omnigraph/json-schema`: updated `graphql-scalars` from `^1.22.4` to `^2.0.1` (in `dependencies`)
`@omnigraph/json-schema`: updated `qs` from `^6.16.1` to `^6.17.1` (in `dependencies`)
`@omnigraph/json-schema`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)
`@omnigraph/json-schema`: added `@graphql-mesh/fusion-composition` at `^0.11.4` (in `dependencies`)
`@omnigraph/json-schema`: added `@graphql-mesh/transport-connect` at `^0.12.4` (in `dependencies`)
`@omnigraph/json-schema`: removed `@graphql-mesh/transport-rest` (was `^0.12.4`) (from `dependencies`)

`@omnigraph/mongo`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@omnigraph/mongo`: updated `graphql-compose` from `^9.3.0` to `^9.3.1` (in `dependencies`)
`@omnigraph/mongo`: updated `mongodb` from `^7.0.0` to `^7.9.1` (in `dependencies`)

`@omnigraph/neo4j`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0` (in `dependencies`)
`@omnigraph/neo4j`: updated `@graphql-tools/schema` from `^11.0.9` to `^11.0.10` (in `dependencies`)
`@omnigraph/neo4j`: updated `neo4j-driver` from `^6.2.0` to `^6.3.0` (in `dependencies`)
`@omnigraph/neo4j`: added `@graphql-mesh/utils` at `^0.107.3` (in `dependencies`)

`@omnigraph/odata`: updated `@graphql-mesh/transport-common` from `^1.1.3` to `^2.0.0` (in `dependencies`)
`@omnigraph/odata`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0` (in `dependencies`)
`@omnigraph/odata`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@omnigraph/odata`: updated `@whatwg-node/fetch` from `^0.10.6` to `^0.12.1` (in `dependencies`)
`@omnigraph/odata`: updated `fast-xml-parser` from `^5.10.1` to `^5.12.1` (in `dependencies`)
`@omnigraph/odata`: updated `graphql-compose` from `^9.3.0` to `^9.3.1` (in `dependencies`)
`@omnigraph/odata`: updated `graphql-scalars` from `^1.22.4` to `^2.0.1` (in `dependencies`)
`@omnigraph/odata`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)
`@omnigraph/odata`: added `@graphql-mesh/transport-connect` at `^0.12.4` (in `dependencies`)
`@omnigraph/odata`: added `json-machete` at `^0.97.8` (in `dependencies`)
`@omnigraph/odata`: removed `@graphql-mesh/transport-rest` (was `^0.12.4`) (from `dependencies`)
`@omnigraph/odata`: removed `dataloader` (was `^2.2.2`) (from `dependencies`)
`@omnigraph/odata`: removed `graphql-parse-resolve-info` (was `^4.13.0`) (from `dependencies`)
`@omnigraph/odata`: removed `http-string-parser` (was `^0.0.6`) (from `dependencies`)
`@omnigraph/odata`: removed `url-join` (was `^6.0.0`) (from `dependencies`)

`@omnigraph/openapi`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@omnigraph/openapi`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@omnigraph/protobuf`: updated `@graphql-mesh/transport-common` from `^1.1.3` to `^2.0.0` (in `dependencies`)
`@omnigraph/protobuf`: updated `@graphql-tools/load-files` from `^8.0.9` to `^8.0.10` (in `dependencies`)
`@omnigraph/protobuf`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@omnigraph/protobuf`: updated `@grpc/grpc-js` from `^1.14.5` to `^1.14.7` (in `dependencies`)
`@omnigraph/protobuf`: updated `graphql-compose` from `^9.3.0` to `^9.3.1` (in `dependencies`)
`@omnigraph/protobuf`: updated `graphql-scalars` from `^1.23.0` to `^2.0.1` (in `dependencies`)
`@omnigraph/protobuf`: updated `protobufjs` from `^7.6.5` to `^8.8.1` (in `dependencies`)
`@omnigraph/protobuf`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)
`@omnigraph/protobuf`: added `@graphql-mesh/utils` at `^0.107.3` (in `dependencies`)
`@omnigraph/protobuf`: removed `globby` (was `^11.1.0`) (from `dependencies`)

`@omnigraph/raml`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0` (in `dependencies`)
`@omnigraph/raml`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@omnigraph/raml`: updated `@whatwg-node/fetch` from `^0.10.6` to `^0.12.1` (in `dependencies`)
`@omnigraph/raml`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

`@omnigraph/soap`: updated `@graphql-mesh/transport-common` from `^1.1.3` to `^2.0.0` (in `dependencies`)
`@omnigraph/soap`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@omnigraph/soap`: updated `@whatwg-node/fetch` from `^0.10.6` to `^0.12.1` (in `dependencies`)
`@omnigraph/soap`: updated `fast-xml-parser` from `^5.10.1` to `^5.12.1` (in `dependencies`)
`@omnigraph/soap`: updated `graphql-compose` from `^9.3.0` to `^9.3.1` (in `dependencies`)
`@omnigraph/soap`: updated `graphql-scalars` from `^1.22.4` to `^2.0.1` (in `dependencies`)
`@omnigraph/soap`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)
`@omnigraph/soap`: added `@graphql-mesh/transport-connect` at `^0.12.4` (in `dependencies`)
`@omnigraph/soap`: removed `@graphql-mesh/transport-rest` (was `^0.12.4`) (from `dependencies`)
`@omnigraph/soap`: removed `@graphql-mesh/transport-soap` (was `^0.13.3`) (from `dependencies`)

`@omnigraph/sql`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@omnigraph/sql`: updated `graphql-compose` from `^9.3.0` to `^9.3.1` (in `dependencies`)
`@omnigraph/sql`: added `@graphql-mesh/string-interpolation` at `^0.5.18` (in `dependencies`)
`@omnigraph/sql`: updated `mysql2` from `^3.14.0` to `^3.26.0` (in `dependencies`)

`@omnigraph/thrift`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
`@omnigraph/thrift`: updated `@whatwg-node/fetch` from `^0.10.6` to `^0.12.1` (in `dependencies`)
`@omnigraph/thrift`: updated `graphql-scalars` from `^1.22.4` to `^2.0.1` (in `dependencies`)
`@omnigraph/thrift`: updated `thrift` from `^0.24.0` to `^0.25.0` (in `dependencies`)
`@omnigraph/thrift`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)
`@omnigraph/thrift`: added `@graphql-mesh/string-interpolation` at `^0.5.18` (in `dependencies`)
`@omnigraph/thrift`: added `@graphql-mesh/transport-connect` at `^0.12.4` (in `dependencies`)
`@omnigraph/thrift`: removed `@graphql-mesh/transport-rest` (was `^0.12.4`) (from `dependencies`)

`json-machete`: updated `@json-schema-tools/meta-schema` from `^1.7.5` to `^1.8.3` (in `dependencies`)
`json-machete`: updated `url-join` from `^4.0.1` to `^6.0.0` (in `dependencies`)
