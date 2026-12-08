---
"@graphql-mesh/apollo-link": minor
"@graphql-mesh/cache-cfw-kv": minor
"@graphql-mesh/cache-file": minor
"@graphql-mesh/cache-inmemory-lru": minor
"@graphql-mesh/cache-localforage": minor
"@graphql-mesh/cache-redis": minor
"@graphql-mesh/cache-upstash-redis": minor
"@graphql-mesh/cli": minor
"@graphql-mesh/compose-cli": major
"@graphql-mesh/config": minor
"@graphql-mesh/fusion-composition": minor
"@graphql-mesh/graphql": minor
"@graphql-mesh/grpc": minor
"@graphql-mesh/http": minor
"@graphql-mesh/incontext-sdk-codegen": minor
"@graphql-mesh/json-schema": minor
"@graphql-mesh/merger-bare": minor
"@graphql-mesh/merger-stitching": minor
"@graphql-mesh/migrate-config-cli": major
"@graphql-mesh/mongoose": minor
"@graphql-mesh/mysql": minor
"@graphql-mesh/neo4j": minor
"@graphql-mesh/odata": minor
"@graphql-mesh/openapi": minor
"@graphql-mesh/plugin-deduplicate-request": minor
"@graphql-mesh/plugin-hive": minor
"@graphql-mesh/plugin-http-cache": minor
"@graphql-mesh/plugin-http-details-extensions": minor
"@graphql-mesh/plugin-jit": minor
"@graphql-mesh/plugin-live-query": minor
"@graphql-mesh/plugin-mock": minor
"@graphql-mesh/plugin-newrelic": minor
"@graphql-mesh/plugin-operation-field-permissions": minor
"@graphql-mesh/plugin-operation-headers": major
"@graphql-mesh/plugin-rate-limit": minor
"@graphql-mesh/plugin-response-cache": minor
"@graphql-mesh/plugin-snapshot": minor
"@graphql-mesh/plugin-statsd": minor
"@graphql-mesh/postgraphile": minor
"@graphql-mesh/raml": minor
"@graphql-mesh/runtime": minor
"@graphql-mesh/soap": minor
"@graphql-mesh/store": minor
"@graphql-mesh/string-interpolation": minor
"@graphql-mesh/supergraph": minor
"@graphql-mesh/thrift": minor
"@graphql-mesh/transform-cache": minor
"@graphql-mesh/transform-encapsulate": minor
"@graphql-mesh/transform-extend": minor
"@graphql-mesh/transform-federation": minor
"@graphql-mesh/transform-filter-schema": minor
"@graphql-mesh/transform-hive": minor
"@graphql-mesh/transform-hoist-field": minor
"@graphql-mesh/transform-naming-convention": minor
"@graphql-mesh/transform-prefix": minor
"@graphql-mesh/transform-prune": minor
"@graphql-mesh/transform-rate-limit": minor
"@graphql-mesh/transform-rename": minor
"@graphql-mesh/transform-replace-field": minor
"@graphql-mesh/transform-resolvers-composition": minor
"@graphql-mesh/transform-transfer-schema": minor
"@graphql-mesh/transform-type-merging": minor
"@graphql-mesh/transport-connect": minor
"@graphql-mesh/transport-neo4j": minor
"@graphql-mesh/transport-protobuf": minor
"@graphql-mesh/transport-sql": minor
"@graphql-mesh/transport-thrift": minor
"@graphql-mesh/tuql": minor
"@graphql-mesh/types": minor
"@graphql-mesh/urql-exchange": minor
"@graphql-mesh/utils": minor
"@omnigraph/json-schema": minor
"@omnigraph/neo4j": minor
"@omnigraph/odata": minor
"@omnigraph/openapi": minor
"@omnigraph/protobuf": minor
"@omnigraph/raml": minor
"@omnigraph/soap": minor
"@omnigraph/sql": minor
"@omnigraph/thrift": minor
"json-machete": minor
---

Align Mesh with Node 22, GraphQL 16/17, Hive logger/pubsub, and disposable teardown

### Why
Mesh still had its own logging, pubsub, and teardown model next to Yoga 6 / Hive Gateway: Mesh DefaultLogger and Mesh PubSub re-exports beside @graphql-hive/logger and @graphql-hive/pubsub; shutdown via pubsub.publish('destroy') that was easy to miss and leaked pools/clients/timers; Node 18/20 engines and loose graphql peers that drift from Yoga 6.

### What changed
- Node.js engines require >=22.18.0 (18/20 dropped).
- graphql peer is ^16.0.0 || ^17.0.0.
- Logging: Mesh Logger / DefaultLogger removed. Use @graphql-hive/logger. Prefer context.log on the request path. Remaining option fields rename logger to log.
- PubSub: Mesh PubSub re-exports removed. Use @graphql-hive/pubsub. The destroy pubsub lifecycle event is removed; tear down with the disposable stack / mesh.destroy() instead of pubsub.publish('destroy').
- Lifecycle: getMesh owns an AsyncDisposableStack and calls disposables.use(...) on disposable cache/handler/transform/plugin/pubsub instances. Components implement [DisposableSymbols] instead of destroy-pubsub subscribers.
- Promises: import handleMaybePromise / fakePromise / fakeRejectPromise / Promise.withResolvers from @whatwg-node/promise-helpers (no Mesh re-exports).
- compose-cli and migrate-config-cli take a major bump (already >=1.0.0). plugin-operation-headers takes a major bump. Other listed packages take a minor bump (0.x breaking).

Package-specific notes:
- Caches (inmemory-lru, localforage, redis, upstash-redis): remove constructor pubsub used for destroy cleanup; dispose the cache via [DisposableSymbols] instead. Redis uses log for connection/IAM logs.
- Runtime: destroy / deferDispose dispose the owned stack instead of publishing destroy; register disposable handlers, transforms, plugins, cache, and pubsub with disposables.use(...).
- Config: resolveCache no longer passes pubsub or store; resolveCustomFetch no longer takes an unused cache argument.
- Types / utils: remove Mesh Logger, DefaultLogger, and Mesh PubSub types/re-exports; rename remaining option field logger to log; wrapFetchWithHooks no longer takes a default logger argument.
- CLI: generated serve/SDK artifacts import AsyncDisposableStack and fakePromise / fakeRejectPromise; serve/polling shutdown may fire-and-forget destroy() where a hanging await was unnecessary.
- Handlers (grpc, mongoose, mysql, neo4j, postgraphile): tear down channels/pools/drivers via [DisposableSymbols] and getMesh registers them with disposables.use(handler).
- Plugins: Hive drops the unused Mesh pubsub option and extra dispose wrapper; HTTP cache uses context.log (no plugin log option); live-query removes required log option; New Relic is Yoga 6 shaped with optional options.log for init diagnostics; StatsD implements asyncDispose.
- Transforms: filter-schema and fusion-composition reject ambiguous type-only globs like !User (use Type.!User); cache-transform waiters use Promise.withResolvers; rate-limit clears timers via dispose.
- Transports: protobuf/gRPC helpers dispose channels; neo4j closes the driver via asyncDispose; thrift async request path throws instead of return Promise.reject(...).
- OpenAPI loader: remove public module-level futureLinks; prefer explicit HATEOASContext.
- Omnigraph protobuf: invalid includeDirs throws instead of return Promise.reject.

### Migration
```bash
node -v # >= 22.18.0
yarn add graphql@^16 @graphql-hive/logger @graphql-hive/pubsub
yarn add @whatwg-node/promise-helpers @whatwg-node/disposablestack
```

```ts
// Before
import { DefaultLogger, PubSub, handleMaybePromise } from '@graphql-mesh/utils'
await pubsub.publish('destroy', undefined)

// After
import { Logger } from '@graphql-hive/logger'
import { MemPubSub } from '@graphql-hive/pubsub'
import { AsyncDisposableStack } from '@whatwg-node/disposablestack'
import { handleMaybePromise } from '@whatwg-node/promise-helpers'

const log = new Logger()
const pubsub = new MemPubSub()
await using disposables = new AsyncDisposableStack()
disposables.use(cache)
disposables.use(handler)
```

Filter schema globs:
```yaml
# Before
filters: ["!User"]
# After
filters: ["Type.!User"]
```
