# @graphql-mesh/json-schema

## 0.113.0

### Minor Changes

- [#9745](https://github.com/ardatan/graphql-mesh/pull/9745)
  [`080bc57`](https://github.com/ardatan/graphql-mesh/commit/080bc575d7f964fb219a797f903e77783f90966d)
  Thanks [@ardatan](https://github.com/ardatan)! - ## Motivation

  Mesh still had its own logging, pubsub, and teardown model next to Yoga 6 / Hive Gateway:

  - Mesh `DefaultLogger` and Mesh PubSub / `HivePubSub` re-exports beside `@graphql-hive/logger` and
    `@graphql-hive/pubsub`
  - Shutdown via `pubsub.publish('destroy')`, with handlers and caches subscribing to that topic
    (easy to miss, leaks pools/clients/timers)
  - Node 18/20 engines and loose `graphql` peers that drift from Yoga 6 / GraphQL Tools

  This release aligns Mesh with that shared platform in one release.

  ## Design decisions
  1. **Node `>=22.18.0`**: matches current Yoga / Hive / WHATWG engines.
  2. **GraphQL peer `^16 || ^17`**: what Yoga 6 and `@graphql-tools/utils` / `schema` / `merge` /
     `executor` support (not `*`).
  3. **Request path prefers context**: use Yoga/Gateway `context.log` / `context.pubsub` when
     present. Constructor `log` / `pubsub` stay only where init-time wiring is required (for example
     live-query subscribe, New Relic agent missing).
  4. **Teardown via Explicit Resource Management**: Mesh tore down with `destroy` pubsub. Now
     components implement `[DisposableSymbols]` and `getMesh` registers them with
     `disposables.use(...)`. Handler/transform/plugin/cache constructors never took a `disposables`
     option; that is unchanged.
  5. **No Mesh re-exports** for Logger, PubSub, or promise helpers; import Hive/WHATWG packages
     directly.

  ## Shared platform changes ()
  - **Node.js `>=22.18.0`** (18/20 dropped).
  - **`graphql` peer `^16.0.0 || ^17.0.0`**.
  - **Logging**: Mesh `Logger` / `DefaultLogger` removed. Use `@graphql-hive/logger`. Prefer
    `context.log` on the request path. Option fields renamed from `logger` to `log` where they
    remain.
  - **PubSub**: Mesh PubSub re-exports removed. Use `@graphql-hive/pubsub`. The **`destroy` pubsub
    lifecycle event is removed**; tear down with the disposable stack / `mesh.destroy()` instead of
    `pubsub.publish('destroy')`.
  - **Lifecycle**: `getMesh` owns an `AsyncDisposableStack` and calls `disposables.use(...)` on
    disposable cache/handler/transform/plugin/pubsub instances. the change is destroy-pubsub
    subscribers replaced by `[DisposableSymbols]`, not "stop injecting disposables into options"
    (those options did not exist ).
  - **Promises**: `handleMaybePromise` / `fakePromise` / `fakeRejectPromise` /
    `Promise.withResolvers` from `@whatwg-node/promise-helpers` (no Mesh re-exports).

  ## Migration checklist

  ```bash
  node -v # >= 22.18.0
  yarn add graphql@^16 @graphql-hive/logger @graphql-hive/pubsub
  yarn add @whatwg-node/promise-helpers @whatwg-node/disposablestack
  ```

  ```ts
  import { Logger } from '@graphql-hive/logger'
  import { MemPubSub } from '@graphql-hive/pubsub'
  import { AsyncDisposableStack } from '@whatwg-node/disposablestack'
  import { fakePromise, handleMaybePromise } from '@whatwg-node/promise-helpers'

  // Before on before:
  // import { DefaultLogger, PubSub, handleMaybePromise } from '@graphql-mesh/utils'
  // await pubsub.publish('destroy', undefined)

  const log = new Logger()
  const pubsub = new MemPubSub()
  await using disposables = new AsyncDisposableStack()
  disposables.use(cache)
  disposables.use(handler)
  ```

  ### Import map (common breakages)

  | Before                                                | After                                                        |
  | ----------------------------------------------------- | ------------------------------------------------------------ |
  | `DefaultLogger` / Mesh `Logger`                       | `Logger` from `@graphql-hive/logger`                         |
  | Mesh `PubSub` / `MemPubSub` / `HivePubSub`            | `@graphql-hive/pubsub`                                       |
  | `handleMaybePromise` / `MaybePromise` from Mesh utils | `@whatwg-node/promise-helpers`                               |
  | `pubsub.publish('destroy')` + destroy subscribers     | `[DisposableSymbols]` + `disposables.use` / `mesh.destroy()` |
  | cache ctor `pubsub` (destroy subscribe)               | removed; dispose the cache instead                           |
  | option field `logger`                                 | `log`                                                        |

  Package-specific breaks (filter globs, cache `pubsub`, http-cache logging, Hive/live-query
  options, OpenAPI `futureLinks`, disposable handlers/transports, ...) are in each package's
  `*-node22-yoga6.md`.

### Patch Changes

- [#10017](https://github.com/ardatan/graphql-mesh/pull/10017)
  [`ba37943`](https://github.com/ardatan/graphql-mesh/commit/ba379435f3d5cf5fcaacde4ff97eccedf31806bd)
  Thanks [@ardatan](https://github.com/ardatan)! - Dependency updates consolidated for release.
  Future dependabot or changeset-bot per-package `*-dependencies.md` files should be folded into
  this file before the next release.

  `@graphql-mesh/apollo-link`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in
  `dependencies`)

  `@graphql-mesh/cache-file`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

  `@graphql-mesh/cache-redis`: updated `@opentelemetry/api` from `^1.9.1` to `^1.10.0` (in
  `dependencies`) `@graphql-mesh/cache-redis`: updated `ioredis` from `^5.11.1` to `^6.0.0` (in
  `dependencies`) `@graphql-mesh/cache-redis`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in
  `dependencies`)

  `@graphql-mesh/cache-upstash-redis`: updated `@upstash/redis` from `^1.41.0` to `^1.41.1` (in
  `dependencies`) `@graphql-mesh/cache-upstash-redis`: added `@graphql-mesh/cross-helpers` at
  `^0.4.18` (in `dependencies`)

  `@graphql-mesh/cli`: updated `@graphql-codegen/core` from `^6.2.0` to `^7.0.0` (in `dependencies`)
  `@graphql-mesh/cli`: updated `@graphql-codegen/typed-document-node` from `^6.1.8` to `^8.0.0` (in
  `dependencies`) `@graphql-mesh/cli`: updated `@graphql-codegen/typescript` from `^7.0.0` to
  `^7.0.1` (in `dependencies`) `@graphql-mesh/cli`: updated
  `@graphql-codegen/typescript-generic-sdk` from `^5.0.1` to `^6.0.1` (in `dependencies`)
  `@graphql-mesh/cli`: updated `@graphql-codegen/typescript-operations` from `^5.1.0` to `^7.0.3`
  (in `dependencies`) `@graphql-mesh/cli`: updated `@graphql-codegen/typescript-resolvers` from
  `^5.1.8` to `^7.0.1` (in `dependencies`) `@graphql-mesh/cli`: updated `@graphql-tools/utils` from
  `^13.2.2` to `^13.2.3` (in `dependencies`) `@graphql-mesh/cli`: updated
  `@graphql-yoga/render-graphiql` from `^6.1.0` to `^6.1.1` (in `dependencies`) `@graphql-mesh/cli`:
  updated `cosmiconfig` from `^9.0.2` to `^10.0.1` (in `dependencies`) `@graphql-mesh/cli`: updated
  `dotenv` from `^17.4.2` to `^18.0.10` (in `dependencies`) `@graphql-mesh/cli`: updated
  `get-tsconfig` from `^4.14.1` to `^4.14.3` (in `dependencies`) `@graphql-mesh/cli`: updated
  `graphql-ws` from `^6.2.1` to `^6.4.1` (in `dependencies`) `@graphql-mesh/cli`: updated
  `graphql-yoga` from `^6.1.0` to `^6.1.1` (in `dependencies`) `@graphql-mesh/cli`: updated `open`
  from `^7.4.2` to `^11.0.4` (in `dependencies`) `@graphql-mesh/cli`: updated `typescript` from
  `^6.0.3` to `^7.0.2` (in `dependencies`) `@graphql-mesh/cli`: updated `ws` from `^8.23.0` to
  `^8.23.1` (in `dependencies`) `@graphql-mesh/cli`: added `@graphql-mesh/cross-helpers` at
  `^0.4.18` (in `dependencies`)

  `@graphql-mesh/compose-cli`: updated `@commander-js/extra-typings` from `^15.0.0` to `^15.1.0` (in
  `dependencies`) `@graphql-mesh/compose-cli`: updated `@graphql-hive/importer` from `^2.0.0` to
  `^3.0.0` (in `dependencies`) `@graphql-mesh/compose-cli`: updated
  `@graphql-tools/code-file-loader` from `^9.1.2` to `^9.1.3` (in `dependencies`)
  `@graphql-mesh/compose-cli`: updated `@graphql-tools/graphql-file-loader` from `^9.1.2` to
  `^9.1.3` (in `dependencies`) `@graphql-mesh/compose-cli`: updated `@graphql-tools/load` from
  `^9.1.3` to `^9.1.4` (in `dependencies`) `@graphql-mesh/compose-cli`: updated
  `@graphql-tools/schema` from `^11.0.9` to `^11.0.10` (in `dependencies`)
  `@graphql-mesh/compose-cli`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in
  `dependencies`) `@graphql-mesh/compose-cli`: updated `@whatwg-node/fetch` from `^0.10.6` to
  `^0.12.1` (in `dependencies`) `@graphql-mesh/compose-cli`: updated `commander` from `^15.0.0` to
  `^15.1.0` (in `dependencies`) `@graphql-mesh/compose-cli`: updated `dotenv` from `^17.4.2` to
  `^18.0.10` (in `dependencies`)

  `@graphql-mesh/config`: updated `@envelop/core` from `^6.0.0` to `^6.0.1` (in `dependencies`)
  `@graphql-mesh/config`: updated `@graphql-tools/code-file-loader` from `^9.1.2` to `^9.1.3` (in
  `dependencies`) `@graphql-mesh/config`: updated `@graphql-tools/graphql-file-loader` from `^9.1.2`
  to `^9.1.3` (in `dependencies`) `@graphql-mesh/config`: updated `@graphql-tools/load` from
  `^9.1.3` to `^9.1.4` (in `dependencies`) `@graphql-mesh/config`: updated `@graphql-tools/utils`
  from `^13.2.2` to `^13.2.3` (in `dependencies`) `@graphql-mesh/config`: updated
  `@graphql-yoga/plugin-persisted-operations` from `^4.1.0` to `^4.1.1` (in `dependencies`)
  `@graphql-mesh/config`: updated `@whatwg-node/fetch` from `^0.10.6` to `^0.12.1` (in
  `dependencies`) `@graphql-mesh/config`: updated `graphql-yoga` from `^6.1.0` to `^6.1.1` (in
  `dependencies`) `@graphql-mesh/config`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in
  `dependencies`)

  `@graphql-mesh/cross-helpers`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in
  `dependencies`)

  `@graphql-mesh/fusion-composition`: updated `@graphql-tools/schema` from `^11.0.9` to `^11.0.10`
  (in `dependencies`) `@graphql-mesh/fusion-composition`: updated `@graphql-tools/utils` from
  `^13.2.2` to `^13.2.3` (in `dependencies`) `@graphql-mesh/fusion-composition`: updated
  `@theguild/federation-composition` from `^0.22.2` to `^0.27.0` (in `dependencies`)
  `@graphql-mesh/fusion-composition`: updated `graphql-scalars` from `^1.23.0` to `^2.0.1` (in
  `dependencies`) `@graphql-mesh/fusion-composition`: updated `minimatch` from `^11.0.8` to
  `^11.0.10` (in `dependencies`) `@graphql-mesh/fusion-composition`: added
  `@graphql-mesh/string-interpolation` at `^0.5.18` (in `dependencies`)

  `@graphql-mesh/fusion-runtime`: updated `@graphql-tools/executor` from `^4.1.9` to `^4.1.10` (in
  `dependencies`) `@graphql-mesh/fusion-runtime`: updated `@graphql-tools/merge` from `^10.0.9` to
  `^10.0.10` (in `dependencies`) `@graphql-mesh/fusion-runtime`: updated `@graphql-tools/utils` from
  `^13.2.2` to `^13.2.3` (in `dependencies`)

  `@graphql-mesh/graphql`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0` (in
  `dependencies`) `@graphql-mesh/graphql`: updated `@graphql-tools/federation` from `^4.6.6` to
  `^5.0.0` (in `dependencies`) `@graphql-mesh/graphql`: updated `@graphql-tools/merge` from
  `^10.0.9` to `^10.0.10` (in `dependencies`) `@graphql-mesh/graphql`: updated
  `@graphql-tools/url-loader` from `^10.0.9` to `^10.0.10` (in `dependencies`)
  `@graphql-mesh/graphql`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in
  `dependencies`) `@graphql-mesh/graphql`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in
  `dependencies`)

  `@graphql-mesh/grpc`: added `@graphql-mesh/transport-protobuf` at `^0.7.2` (in `dependencies`)
  `@graphql-mesh/grpc`: added `@omnigraph/protobuf` at `^0.3.2` (in `dependencies`)
  `@graphql-mesh/grpc`: removed `@graphql-mesh/transport-grpc` (was `^0.7.2`) (from `dependencies`)
  `@graphql-mesh/grpc`: removed `@omnigraph/grpc` (was `^0.3.2`) (from `dependencies`)

  `@graphql-mesh/http`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in
  `dependencies`) `@graphql-mesh/http`: updated `@whatwg-node/server` from `^0.13.2` to `^0.13.3`
  (in `dependencies`) `@graphql-mesh/http`: updated `graphql-yoga` from `^6.1.0` to `^6.1.1` (in
  `dependencies`) `@graphql-mesh/http`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in
  `dependencies`)

  `@graphql-mesh/incontext-sdk-codegen`: updated `@graphql-codegen/core` from `^6.2.0` to `^7.0.0`
  (in `dependencies`) `@graphql-mesh/incontext-sdk-codegen`: updated
  `@graphql-codegen/plugin-helpers` from `^7.4.2` to `^8.0.0` (in `dependencies`)
  `@graphql-mesh/incontext-sdk-codegen`: updated `@graphql-codegen/typescript` from `^7.0.0` to
  `^7.0.1` (in `dependencies`) `@graphql-mesh/incontext-sdk-codegen`: updated `@graphql-tools/utils`
  from `^13.2.2` to `^13.2.3` (in `dependencies`) `@graphql-mesh/incontext-sdk-codegen`: updated
  `graphql-scalars` from `^1.25.0` to `^2.0.1` (in `dependencies`)
  `@graphql-mesh/incontext-sdk-codegen`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in
  `dependencies`)

  `@graphql-mesh/json-schema`: updated `@json-schema-tools/meta-schema` from `^1.7.5` to `^1.8.3`
  (in `dependencies`) `@graphql-mesh/json-schema`: updated `graphql-compose` from `^9.3.0` to
  `^9.3.1` (in `dependencies`) `@graphql-mesh/json-schema`: added `@graphql-mesh/cross-helpers` at
  `^0.4.18` (in `dependencies`) `@graphql-mesh/json-schema`: added `graphql-scalars` at `^2.0.1` (in
  `dependencies`)

  `@graphql-mesh/merger-bare`: updated `@graphql-tools/schema` from `^11.0.9` to `^11.0.10` (in
  `dependencies`) `@graphql-mesh/merger-bare`: updated `@graphql-tools/utils` from `^13.2.2` to
  `^13.2.3` (in `dependencies`)

  `@graphql-mesh/merger-stitching`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0`
  (in `dependencies`) `@graphql-mesh/merger-stitching`: updated `@graphql-tools/schema` from
  `^11.0.9` to `^11.0.10` (in `dependencies`) `@graphql-mesh/merger-stitching`: updated
  `@graphql-tools/stitch` from `^10.4.5` to `^11.0.0` (in `dependencies`)
  `@graphql-mesh/merger-stitching`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in
  `dependencies`)

  `@graphql-mesh/migrate-config-cli`: updated `prettier` from `^3.9.10` to `^3.10.1` (in
  `dependencies`)

  `@graphql-mesh/mongoose`: updated `@graphql-hive/logger` from `previous` to `^2.0.0` (in
  `dependencies`) `@graphql-mesh/mongoose`: updated `@graphql-hive/pubsub` from `previous` to
  `^3.0.0` (in `dependencies`)

  `@graphql-mesh/mysql`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in
  `dependencies`) `@graphql-mesh/mysql`: added `@omnigraph/sql` at `0.1.0` (in `dependencies`)
  `@graphql-mesh/mysql`: removed `@omnigraph/mysql` (was `^0.12.3`) (from `dependencies`)

  `@graphql-mesh/plugin-deduplicate-request`: updated `@graphql-tools/utils` from `^13.2.2` to
  `^13.2.3` (in `dependencies`)

  `@graphql-mesh/plugin-hive`: updated `@graphql-hive/yoga` from `^0.50.2` to `^0.51.0` (in
  `dependencies`) `@graphql-mesh/plugin-hive`: updated `graphql-yoga` from `^6.1.0` to `^6.1.1` (in
  `dependencies`) `@graphql-mesh/plugin-hive`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in
  `dependencies`)

  `@graphql-mesh/plugin-http-cache`: updated `@whatwg-node/fetch` from `^0.10.6` to `^0.12.1` (in
  `dependencies`)

  `@graphql-mesh/plugin-http-details-extensions`: updated `@envelop/core` from `^6.0.0` to `^6.0.1`
  (in `dependencies`) `@graphql-mesh/plugin-http-details-extensions`: updated `@whatwg-node/fetch`
  from `^0.10.6` to `^0.12.1` (in `dependencies`)

  `@graphql-mesh/plugin-jit`: updated `@envelop/core` from `^6.0.0` to `^6.0.1` (in `dependencies`)
  `@graphql-mesh/plugin-jit`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in
  `dependencies`)

  `@graphql-mesh/plugin-live-query`: updated `@envelop/core` from `^6.0.0` to `^6.0.1` (in
  `dependencies`) `@graphql-mesh/plugin-live-query`: updated `@envelop/live-query` from `^11.0.0` to
  `^11.0.1` (in `dependencies`) `@graphql-mesh/plugin-live-query`: added
  `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

  `@graphql-mesh/plugin-mock`: updated `@graphql-tools/executor` from `^4.1.9` to `^4.1.10` (in
  `dependencies`) `@graphql-mesh/plugin-mock`: updated `@graphql-tools/mock` from `^10.1.4` to
  `^10.1.5` (in `dependencies`) `@graphql-mesh/plugin-mock`: updated `@graphql-tools/schema` from
  `^11.0.9` to `^11.0.10` (in `dependencies`) `@graphql-mesh/plugin-mock`: updated
  `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
  `@graphql-mesh/plugin-mock`: updated `graphql-scalars` from `^1.22.4` to `^2.0.1` (in
  `dependencies`) `@graphql-mesh/plugin-mock`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in
  `dependencies`)

  `@graphql-mesh/plugin-newrelic`: updated `@envelop/core` from `^6.0.0` to `^6.0.1` (in
  `dependencies`) `@graphql-mesh/plugin-newrelic`: updated `@envelop/newrelic` from `^11.0.0` to
  `^11.0.1` (in `dependencies`) `@graphql-mesh/plugin-newrelic`: updated `graphql-yoga` from
  `^6.1.0` to `^6.1.1` (in `dependencies`) `@graphql-mesh/plugin-newrelic`: added
  `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

  `@graphql-mesh/plugin-operation-field-permissions`: updated `@envelop/core` from `^6.0.0` to
  `^6.0.1` (in `dependencies`) `@graphql-mesh/plugin-operation-field-permissions`: updated
  `@envelop/operation-field-permissions` from `^10.0.1` to `^10.0.2` (in `dependencies`)
  `@graphql-mesh/plugin-operation-field-permissions`: added `@graphql-mesh/cross-helpers` at
  `^0.4.18` (in `dependencies`)

  `@graphql-mesh/plugin-rate-limit`: updated `@envelop/rate-limiter` from `^11.0.0` to `^11.0.1` (in
  `dependencies`) `@graphql-mesh/plugin-rate-limit`: updated `@graphql-tools/utils` from `^13.2.2`
  to `^13.2.3` (in `dependencies`) `@graphql-mesh/plugin-rate-limit`: added
  `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

  `@graphql-mesh/plugin-response-cache`: updated `@envelop/core` from `^6.0.0` to `^6.0.1` (in
  `dependencies`) `@graphql-mesh/plugin-response-cache`: updated `@envelop/response-cache` from
  `^10.0.0` to `^10.0.1` (in `dependencies`) `@graphql-mesh/plugin-response-cache`: updated
  `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
  `@graphql-mesh/plugin-response-cache`: updated `@graphql-yoga/plugin-response-cache` from `^4.1.0`
  to `^4.1.1` (in `dependencies`) `@graphql-mesh/plugin-response-cache`: updated `graphql-yoga` from
  `^6.1.0` to `^6.1.1` (in `dependencies`) `@graphql-mesh/plugin-response-cache`: added
  `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

  `@graphql-mesh/plugin-snapshot`: updated `@whatwg-node/fetch` from `^0.10.6` to `^0.12.1` (in
  `dependencies`) `@graphql-mesh/plugin-snapshot`: updated `minimatch` from `^11.0.8` to `^11.0.10`
  (in `dependencies`) `@graphql-mesh/plugin-snapshot`: added `@graphql-mesh/cross-helpers` at
  `^0.4.18` (in `dependencies`)

  `@graphql-mesh/plugin-statsd`: updated `@envelop/core` from `^6.0.0` to `^6.0.1` (in
  `dependencies`) `@graphql-mesh/plugin-statsd`: updated `@envelop/statsd` from `^9.0.0` to `^9.0.1`
  (in `dependencies`) `@graphql-mesh/plugin-statsd`: updated `hot-shots` from `^17.1.1` to `^18.0.2`
  (in `dependencies`)

  `@graphql-mesh/postgraphile`: updated `@graphql-hive/logger` from `previous` to `^2.0.0` (in
  `dependencies`) `@graphql-mesh/postgraphile`: updated `@graphql-hive/pubsub` from `previous` to
  `^3.0.0` (in `dependencies`) `@graphql-mesh/postgraphile`: updated `@graphql-tools/delegate` from
  `previous` to `^13.0.0` (in `dependencies`)

  `@graphql-mesh/runtime`: updated `@envelop/core` from `^6.0.0` to `^6.0.1` (in `dependencies`)
  `@graphql-mesh/runtime`: updated `@envelop/extended-validation` from `^8.0.1` to `^8.0.2` (in
  `dependencies`) `@graphql-mesh/runtime`: updated `@graphql-tools/batch-delegate` from `^10.1.7` to
  `^11.0.0` (in `dependencies`) `@graphql-mesh/runtime`: updated `@graphql-tools/delegate` from
  `^12.3.3` to `^13.0.0` (in `dependencies`) `@graphql-mesh/runtime`: updated
  `@graphql-tools/executor` from `^4.1.9` to `^4.1.10` (in `dependencies`) `@graphql-mesh/runtime`:
  updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
  `@graphql-mesh/runtime`: updated `@graphql-tools/wrap` from `^11.2.5` to `^12.0.0` (in
  `dependencies`) `@graphql-mesh/runtime`: updated `@whatwg-node/fetch` from `^0.10.6` to `^0.12.1`
  (in `dependencies`) `@graphql-mesh/runtime`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in
  `dependencies`)

  `@graphql-mesh/soap`: updated `@graphql-mesh/transport-common` from `^1.1.3` to `^2.0.0` (in
  `dependencies`) `@graphql-mesh/soap`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3`
  (in `dependencies`) `@graphql-mesh/soap`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in
  `dependencies`)

  `@graphql-mesh/store`: updated `@graphql-inspector/core` from `^7.1.3` to `^8.1.5` (in
  `dependencies`) `@graphql-mesh/store`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3`
  (in `dependencies`) `@graphql-mesh/store`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in
  `dependencies`)

  `@graphql-mesh/string-interpolation`: updated `dayjs` from `^1.11.21` to `^1.11.23` (in
  `dependencies`)

  `@graphql-mesh/subgraph`: updated `@apollo/subgraph` from `^2.16.0` to `^2.17.0` (in
  `dependencies`) `@graphql-mesh/subgraph`: updated `@graphql-hive/pubsub` from `^2.2.1` to `^3.0.0`
  (in `dependencies`) `@graphql-mesh/subgraph`: updated `@graphql-tools/schema` from `^11.0.9` to
  `^11.0.10` (in `dependencies`)

  `@graphql-mesh/supergraph`: updated `@graphql-tools/federation` from `^4.6.6` to `^5.0.0` (in
  `dependencies`) `@graphql-mesh/supergraph`: updated `@graphql-tools/url-loader` from `^10.0.9` to
  `^10.0.10` (in `dependencies`) `@graphql-mesh/supergraph`: updated `@graphql-tools/utils` from
  `^13.2.2` to `^13.2.3` (in `dependencies`) `@graphql-mesh/supergraph`: added
  `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

  `@graphql-mesh/thrift`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in
  `dependencies`) `@graphql-mesh/thrift`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in
  `dependencies`)

  `@graphql-mesh/transform-cache`: updated `@graphql-tools/resolvers-composition` from `^8.0.10` to
  `^8.0.11` (in `dependencies`) `@graphql-mesh/transform-cache`: updated `@graphql-tools/schema`
  from `^11.0.9` to `^11.0.10` (in `dependencies`) `@graphql-mesh/transform-cache`: updated
  `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
  `@graphql-mesh/transform-cache`: updated `dayjs` from `^1.11.21` to `^1.11.23` (in `dependencies`)
  `@graphql-mesh/transform-cache`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in
  `dependencies`)

  `@graphql-mesh/transform-encapsulate`: updated `@graphql-tools/delegate` from `^12.3.3` to
  `^13.0.0` (in `dependencies`) `@graphql-mesh/transform-encapsulate`: updated
  `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
  `@graphql-mesh/transform-encapsulate`: updated `@graphql-tools/wrap` from `^11.2.5` to `^12.0.0`
  (in `dependencies`)

  `@graphql-mesh/transform-extend`: updated `@graphql-tools/code-file-loader` from `^9.1.2` to
  `^9.1.3` (in `dependencies`) `@graphql-mesh/transform-extend`: updated
  `@graphql-tools/graphql-file-loader` from `^9.1.2` to `^9.1.3` (in `dependencies`)
  `@graphql-mesh/transform-extend`: updated `@graphql-tools/load` from `^9.1.3` to `^9.1.4` (in
  `dependencies`) `@graphql-mesh/transform-extend`: updated `@graphql-tools/schema` from `^11.0.9`
  to `^11.0.10` (in `dependencies`) `@graphql-mesh/transform-extend`: updated `@graphql-tools/utils`
  from `^13.2.2` to `^13.2.3` (in `dependencies`) `@graphql-mesh/transform-extend`: added
  `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

  `@graphql-mesh/transform-federation`: updated `@apollo/subgraph` from `^2.16.0` to `^2.17.0` (in
  `dependencies`) `@graphql-mesh/transform-federation`: updated `@graphql-tools/delegate` from
  `^12.3.3` to `^13.0.0` (in `dependencies`) `@graphql-mesh/transform-federation`: updated
  `@graphql-tools/stitching-directives` from `^4.1.7` to `^5.0.0` (in `dependencies`)
  `@graphql-mesh/transform-federation`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3`
  (in `dependencies`)

  `@graphql-mesh/transform-filter-schema`: updated `@graphql-tools/delegate` from `^12.3.3` to
  `^13.0.0` (in `dependencies`) `@graphql-mesh/transform-filter-schema`: updated
  `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
  `@graphql-mesh/transform-filter-schema`: updated `@graphql-tools/wrap` from `^11.2.5` to `^12.0.0`
  (in `dependencies`) `@graphql-mesh/transform-filter-schema`: updated `minimatch` from `^11.0.8` to
  `^11.0.10` (in `dependencies`)

  `@graphql-mesh/transform-hive`: updated `@graphql-hive/core` from `^0.24.0` to `^0.25.0` (in
  `dependencies`) `@graphql-mesh/transform-hive`: updated `@graphql-tools/delegate` from `^12.3.3`
  to `^13.0.0` (in `dependencies`) `@graphql-mesh/transform-hive`: updated `@graphql-tools/utils`
  from `^13.2.2` to `^13.2.3` (in `dependencies`) `@graphql-mesh/transform-hive`: added
  `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

  `@graphql-mesh/transform-hoist-field`: updated `@graphql-tools/delegate` from `^12.3.3` to
  `^13.0.0` (in `dependencies`) `@graphql-mesh/transform-hoist-field`: updated
  `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
  `@graphql-mesh/transform-hoist-field`: updated `@graphql-tools/wrap` from `^11.2.5` to `^12.0.0`
  (in `dependencies`)

  `@graphql-mesh/transform-naming-convention`: updated `@graphql-tools/delegate` from `^12.3.3` to
  `^13.0.0` (in `dependencies`) `@graphql-mesh/transform-naming-convention`: updated
  `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
  `@graphql-mesh/transform-naming-convention`: updated `@graphql-tools/wrap` from `^11.2.5` to
  `^12.0.0` (in `dependencies`) `@graphql-mesh/transform-naming-convention`: updated
  `graphql-scalars` from `^1.22.4` to `^2.0.1` (in `dependencies`)

  `@graphql-mesh/transform-prefix`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0`
  (in `dependencies`) `@graphql-mesh/transform-prefix`: updated `@graphql-tools/utils` from
  `^13.2.2` to `^13.2.3` (in `dependencies`) `@graphql-mesh/transform-prefix`: updated
  `@graphql-tools/wrap` from `^11.2.5` to `^12.0.0` (in `dependencies`)
  `@graphql-mesh/transform-prefix`: updated `graphql-scalars` from `^1.22.4` to `^2.0.1` (in
  `dependencies`)

  `@graphql-mesh/transform-prune`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in
  `dependencies`)

  `@graphql-mesh/transform-rate-limit`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3`
  (in `dependencies`) `@graphql-mesh/transform-rate-limit`: updated `minimatch` from `^11.0.8` to
  `^11.0.10` (in `dependencies`) `@graphql-mesh/transform-rate-limit`: added
  `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

  `@graphql-mesh/transform-rename`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0`
  (in `dependencies`) `@graphql-mesh/transform-rename`: updated `@graphql-tools/utils` from
  `^13.2.2` to `^13.2.3` (in `dependencies`) `@graphql-mesh/transform-rename`: updated
  `@graphql-tools/wrap` from `^11.2.5` to `^12.0.0` (in `dependencies`)
  `@graphql-mesh/transform-rename`: updated `graphql-scalars` from `^1.22.4` to `^2.0.1` (in
  `dependencies`)

  `@graphql-mesh/transform-replace-field`: updated `@graphql-tools/code-file-loader` from `^9.1.2`
  to `^9.1.3` (in `dependencies`) `@graphql-mesh/transform-replace-field`: updated
  `@graphql-tools/graphql-file-loader` from `^9.1.2` to `^9.1.3` (in `dependencies`)
  `@graphql-mesh/transform-replace-field`: updated `@graphql-tools/load` from `^9.1.3` to `^9.1.4`
  (in `dependencies`) `@graphql-mesh/transform-replace-field`: updated `@graphql-tools/utils` from
  `^13.2.2` to `^13.2.3` (in `dependencies`)

  `@graphql-mesh/transform-resolvers-composition`: updated `@graphql-tools/resolvers-composition`
  from `^8.0.10` to `^8.0.11` (in `dependencies`) `@graphql-mesh/transform-resolvers-composition`:
  updated `@graphql-tools/schema` from `^11.0.9` to `^11.0.10` (in `dependencies`)

  `@graphql-mesh/transform-transfer-schema`: updated `@graphql-tools/utils` from `^13.2.2` to
  `^13.2.3` (in `dependencies`)

  `@graphql-mesh/transform-type-merging`: updated `@graphql-tools/delegate` from `^12.3.3` to
  `^13.0.0` (in `dependencies`) `@graphql-mesh/transform-type-merging`: updated
  `@graphql-tools/stitching-directives` from `^4.1.7` to `^5.0.0` (in `dependencies`)

  `@graphql-mesh/transport-common`: updated `@graphql-tools/executor` from `^4.1.9` to `^4.1.10` (in
  `dependencies`) `@graphql-mesh/transport-common`: updated `@graphql-tools/utils` from `^13.2.2` to
  `^13.2.3` (in `dependencies`)

  `@graphql-mesh/transport-connect`: updated `@apollo/subgraph` from `^2.16.0` to `^2.17.0` (in
  `dependencies`) `@graphql-mesh/transport-connect`: updated `@graphql-mesh/transport-common` from
  `^1.1.3` to `^2.0.0` (in `dependencies`) `@graphql-mesh/transport-connect`: updated
  `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
  `@graphql-mesh/transport-connect`: updated `@whatwg-node/fetch` from `^0.10.6` to `^0.12.1` (in
  `dependencies`) `@graphql-mesh/transport-connect`: updated `fast-xml-parser` from `^5.10.1` to
  `^5.12.1` (in `dependencies`) `@graphql-mesh/transport-connect`: updated `graphql-scalars` from
  `^1.22.4` to `^2.0.1` (in `dependencies`) `@graphql-mesh/transport-connect`: updated `qs` from
  `^6.16.1` to `^6.17.1` (in `dependencies`) `@graphql-mesh/transport-connect`: added
  `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`) `@graphql-mesh/transport-connect`:
  added `dataloader` at `^2.2.2` (in `dependencies`) `@graphql-mesh/transport-connect`: added
  `http-string-parser` at `^0.0.6` (in `dependencies`) `@graphql-mesh/transport-connect`: added
  `json-machete` at `^0.97.8` (in `dependencies`) `@graphql-mesh/transport-connect`: added
  `pascal-case` at `^3.1.2` (in `dependencies`) `@graphql-mesh/transport-connect`: removed
  `url-join` (was `6.0.0`) (from `dependencies`)

  `@graphql-mesh/transport-http`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in
  `dependencies`)

  `@graphql-mesh/transport-http-callback`: updated `@graphql-tools/utils` from `^13.2.2` to
  `^13.2.3` (in `dependencies`)

  `@graphql-mesh/transport-mongo`: updated `@graphql-mesh/transport-common` from `^1.1.3` to
  `^2.0.0` (in `dependencies`) `@graphql-mesh/transport-mongo`: updated `@graphql-tools/utils` from
  `^13.2.2` to `^13.2.3` (in `dependencies`) `@graphql-mesh/transport-mongo`: updated `mongodb` from
  `^7.0.0` to `^7.9.1` (in `dependencies`) `@graphql-mesh/transport-mongo`: added
  `@graphql-mesh/string-interpolation` at `^0.5.18` (in `dependencies`)

  `@graphql-mesh/transport-neo4j`: updated `@graphql-mesh/transport-common` from `^1.1.3` to
  `^2.0.0` (in `dependencies`) `@graphql-mesh/transport-neo4j`: updated `@graphql-tools/delegate`
  from `^12.3.3` to `^13.0.0` (in `dependencies`) `@graphql-mesh/transport-neo4j`: updated
  `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
  `@graphql-mesh/transport-neo4j`: updated `@neo4j/graphql` from `^7.6.7` to `^7.6.8` (in
  `dependencies`) `@graphql-mesh/transport-neo4j`: updated `neo4j-driver` from `^6.2.0` to `^6.3.0`
  (in `dependencies`) `@graphql-mesh/transport-neo4j`: added `@graphql-mesh/cross-helpers` at
  `^0.4.18` (in `dependencies`) `@graphql-mesh/transport-neo4j`: added
  `@graphql-mesh/string-interpolation` at `^0.5.18` (in `dependencies`)
  `@graphql-mesh/transport-neo4j`: added `@graphql-mesh/utils` at `^0.107.3` (in `dependencies`)

  `@graphql-mesh/transport-protobuf`: updated `@apollo/subgraph` from `^2.16.0` to `^2.17.0` (in
  `dependencies`) `@graphql-mesh/transport-protobuf`: updated `@graphql-mesh/transport-common` from
  `^1.1.3` to `^2.0.0` (in `dependencies`) `@graphql-mesh/transport-protobuf`: updated
  `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
  `@graphql-mesh/transport-protobuf`: updated `@grpc/grpc-js` from `^1.14.5` to `^1.14.7` (in
  `dependencies`) `@graphql-mesh/transport-protobuf`: updated `graphql-scalars` from `^1.22.4` to
  `^2.0.1` (in `dependencies`) `@graphql-mesh/transport-protobuf`: updated `protobufjs` from
  `^7.6.5` to `^8.8.1` (in `dependencies`) `@graphql-mesh/transport-protobuf`: added
  `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`) `@graphql-mesh/transport-protobuf`:
  added `@whatwg-node/fetch` at `^0.12.1` (in `dependencies`)

  `@graphql-mesh/transport-sql`: updated `@apollo/subgraph` from `^2.16.0` to `^2.17.0` (in
  `dependencies`) `@graphql-mesh/transport-sql`: updated `@graphql-mesh/transport-common` from
  `^1.1.3` to `^2.0.0` (in `dependencies`) `@graphql-mesh/transport-sql`: updated
  `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
  `@graphql-mesh/transport-sql`: updated `graphile-config` from `^0.0.1-beta.14` to `^1.1.2` (in
  `dependencies`) `@graphql-mesh/transport-sql`: added `@graphql-mesh/string-interpolation` at
  `^0.5.18` (in `dependencies`) `@graphql-mesh/transport-sql`: updated `mysql2` from `^3.14.0` to
  `^3.26.0` (in `dependencies`)

  `@graphql-mesh/transport-thrift`: updated `@graphql-mesh/transport-common` from `^1.1.3` to
  `^2.0.0` (in `dependencies`) `@graphql-mesh/transport-thrift`: updated `@graphql-tools/utils` from
  `^13.2.2` to `^13.2.3` (in `dependencies`)

  `@graphql-mesh/transport-ws`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in
  `dependencies`)

  `@graphql-mesh/tuql`: removed `@omnigraph/sqlite` (from `dependencies`) `@graphql-mesh/tuql`:
  added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`) `@graphql-mesh/tuql`: added
  `tuql` at `^1.7.0` (in `optionalDependencies`)

  `@graphql-mesh/types`: updated `@graphql-tools/batch-delegate` from `^10.1.7` to `^11.0.0` (in
  `dependencies`) `@graphql-mesh/types`: updated `@graphql-tools/delegate` from `^12.3.3` to
  `^13.0.0` (in `dependencies`) `@graphql-mesh/types`: updated `@graphql-tools/utils` from `^13.2.2`
  to `^13.2.3` (in `dependencies`)

  `@graphql-mesh/urql-exchange`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in
  `dependencies`)

  `@graphql-mesh/utils`: updated `@envelop/instrumentation` from `^2.0.0` to `^2.0.1` (in
  `dependencies`) `@graphql-mesh/utils`: updated `@graphql-tools/batch-delegate` from `^10.1.7` to
  `^11.0.0` (in `dependencies`) `@graphql-mesh/utils`: updated `@graphql-tools/delegate` from
  `^12.3.3` to `^13.0.0` (in `dependencies`) `@graphql-mesh/utils`: updated `@graphql-tools/utils`
  from `^13.2.2` to `^13.2.3` (in `dependencies`) `@graphql-mesh/utils`: updated
  `@graphql-tools/wrap` from `^11.2.5` to `^12.0.0` (in `dependencies`) `@graphql-mesh/utils`:
  updated `@whatwg-node/fetch` from `^0.10.6` to `^0.12.1` (in `dependencies`)
  `@graphql-mesh/utils`: updated `js-yaml` from `^4.3.2` to `^5.2.3` (in `dependencies`)
  `@graphql-mesh/utils`: updated `tiny-lru` from `^13.0.0` to `^13.1.1` (in `dependencies`)
  `@graphql-mesh/utils`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in `dependencies`)

  `@graphql-tools/batch-delegate`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in
  `dependencies`)

  `@graphql-tools/batch-execute`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in
  `dependencies`)

  `@graphql-tools/delegate`: updated `@graphql-tools/executor` from `^4.1.9` to `^4.1.10` (in
  `dependencies`) `@graphql-tools/delegate`: updated `@graphql-tools/schema` from `^11.0.9` to
  `^11.0.10` (in `dependencies`) `@graphql-tools/delegate`: updated `@graphql-tools/utils` from
  `^13.2.2` to `^13.2.3` (in `dependencies`)

  `@graphql-tools/executor-common`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in
  `dependencies`)

  `@graphql-tools/executor-graphql-ws`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3`
  (in `dependencies`)

  `@graphql-tools/executor-http`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in
  `dependencies`)

  `@graphql-tools/federation`: updated `@graphql-tools/executor` from `^4.1.9` to `^4.1.10` (in
  `dependencies`) `@graphql-tools/federation`: updated `@graphql-tools/merge` from `^10.0.9` to
  `^10.0.10` (in `dependencies`) `@graphql-tools/federation`: updated `@graphql-tools/schema` from
  `^11.0.9` to `^11.0.10` (in `dependencies`) `@graphql-tools/federation`: updated
  `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

  `@graphql-tools/stitch`: updated `@graphql-tools/executor` from `^4.1.9` to `^4.1.10` (in
  `dependencies`) `@graphql-tools/stitch`: updated `@graphql-tools/merge` from `^10.0.9` to
  `^10.0.10` (in `dependencies`) `@graphql-tools/stitch`: updated `@graphql-tools/schema` from
  `^11.0.9` to `^11.0.10` (in `dependencies`) `@graphql-tools/stitch`: updated
  `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)

  `@graphql-tools/stitching-directives`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3`
  (in `dependencies`)

  `@graphql-tools/wrap`: updated `@graphql-tools/schema` from `^11.0.9` to `^11.0.10` (in
  `dependencies`) `@graphql-tools/wrap`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3`
  (in `dependencies`)

  `@omnigraph/json-schema`: updated `@graphql-mesh/transport-common` from `^1.1.3` to `^2.0.0` (in
  `dependencies`) `@omnigraph/json-schema`: updated `@graphql-tools/delegate` from `^12.3.3` to
  `^13.0.0` (in `dependencies`) `@omnigraph/json-schema`: updated `@graphql-tools/utils` from
  `^13.2.2` to `^13.2.3` (in `dependencies`) `@omnigraph/json-schema`: updated
  `@json-schema-tools/meta-schema` from `^1.7.5` to `^1.8.3` (in `dependencies`)
  `@omnigraph/json-schema`: updated `@whatwg-node/fetch` from `^0.10.6` to `^0.12.1` (in
  `dependencies`) `@omnigraph/json-schema`: updated `graphql-compose` from `^9.3.0` to `^9.3.1` (in
  `dependencies`) `@omnigraph/json-schema`: updated `graphql-scalars` from `^1.22.4` to `^2.0.1` (in
  `dependencies`) `@omnigraph/json-schema`: updated `qs` from `^6.16.1` to `^6.17.1` (in
  `dependencies`) `@omnigraph/json-schema`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in
  `dependencies`) `@omnigraph/json-schema`: added `@graphql-mesh/fusion-composition` at `^0.11.4`
  (in `dependencies`) `@omnigraph/json-schema`: added `@graphql-mesh/transport-connect` at `^0.12.4`
  (in `dependencies`) `@omnigraph/json-schema`: removed `@graphql-mesh/transport-rest` (was
  `^0.12.4`) (from `dependencies`)

  `@omnigraph/mongo`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
  `@omnigraph/mongo`: updated `graphql-compose` from `^9.3.0` to `^9.3.1` (in `dependencies`)
  `@omnigraph/mongo`: updated `mongodb` from `^7.0.0` to `^7.9.1` (in `dependencies`)

  `@omnigraph/neo4j`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0` (in
  `dependencies`) `@omnigraph/neo4j`: updated `@graphql-tools/schema` from `^11.0.9` to `^11.0.10`
  (in `dependencies`) `@omnigraph/neo4j`: updated `neo4j-driver` from `^6.2.0` to `^6.3.0` (in
  `dependencies`) `@omnigraph/neo4j`: added `@graphql-mesh/utils` at `^0.107.3` (in `dependencies`)

  `@omnigraph/odata`: updated `@graphql-mesh/transport-common` from `^1.1.3` to `^2.0.0` (in
  `dependencies`) `@omnigraph/odata`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0`
  (in `dependencies`) `@omnigraph/odata`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3`
  (in `dependencies`) `@omnigraph/odata`: updated `@whatwg-node/fetch` from `^0.10.6` to `^0.12.1`
  (in `dependencies`) `@omnigraph/odata`: updated `fast-xml-parser` from `^5.10.1` to `^5.12.1` (in
  `dependencies`) `@omnigraph/odata`: updated `graphql-compose` from `^9.3.0` to `^9.3.1` (in
  `dependencies`) `@omnigraph/odata`: updated `graphql-scalars` from `^1.22.4` to `^2.0.1` (in
  `dependencies`) `@omnigraph/odata`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in
  `dependencies`) `@omnigraph/odata`: added `@graphql-mesh/transport-connect` at `^0.12.4` (in
  `dependencies`) `@omnigraph/odata`: added `json-machete` at `^0.97.8` (in `dependencies`)
  `@omnigraph/odata`: removed `@graphql-mesh/transport-rest` (was `^0.12.4`) (from `dependencies`)
  `@omnigraph/odata`: removed `dataloader` (was `^2.2.2`) (from `dependencies`) `@omnigraph/odata`:
  removed `graphql-parse-resolve-info` (was `^4.13.0`) (from `dependencies`) `@omnigraph/odata`:
  removed `http-string-parser` (was `^0.0.6`) (from `dependencies`) `@omnigraph/odata`: removed
  `url-join` (was `^6.0.0`) (from `dependencies`)

  `@omnigraph/openapi`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in
  `dependencies`) `@omnigraph/openapi`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in
  `dependencies`)

  `@omnigraph/protobuf`: updated `@graphql-mesh/transport-common` from `^1.1.3` to `^2.0.0` (in
  `dependencies`) `@omnigraph/protobuf`: updated `@graphql-tools/load-files` from `^8.0.9` to
  `^8.0.10` (in `dependencies`) `@omnigraph/protobuf`: updated `@graphql-tools/utils` from `^13.2.2`
  to `^13.2.3` (in `dependencies`) `@omnigraph/protobuf`: updated `@grpc/grpc-js` from `^1.14.5` to
  `^1.14.7` (in `dependencies`) `@omnigraph/protobuf`: updated `graphql-compose` from `^9.3.0` to
  `^9.3.1` (in `dependencies`) `@omnigraph/protobuf`: updated `graphql-scalars` from `^1.23.0` to
  `^2.0.1` (in `dependencies`) `@omnigraph/protobuf`: updated `protobufjs` from `^7.6.5` to `^8.8.1`
  (in `dependencies`) `@omnigraph/protobuf`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in
  `dependencies`) `@omnigraph/protobuf`: added `@graphql-mesh/utils` at `^0.107.3` (in
  `dependencies`) `@omnigraph/protobuf`: removed `globby` (was `^11.1.0`) (from `dependencies`)

  `@omnigraph/raml`: updated `@graphql-tools/delegate` from `^12.3.3` to `^13.0.0` (in
  `dependencies`) `@omnigraph/raml`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in
  `dependencies`) `@omnigraph/raml`: updated `@whatwg-node/fetch` from `^0.10.6` to `^0.12.1` (in
  `dependencies`) `@omnigraph/raml`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in
  `dependencies`)

  `@omnigraph/soap`: updated `@graphql-mesh/transport-common` from `^1.1.3` to `^2.0.0` (in
  `dependencies`) `@omnigraph/soap`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in
  `dependencies`) `@omnigraph/soap`: updated `@whatwg-node/fetch` from `^0.10.6` to `^0.12.1` (in
  `dependencies`) `@omnigraph/soap`: updated `fast-xml-parser` from `^5.10.1` to `^5.12.1` (in
  `dependencies`) `@omnigraph/soap`: updated `graphql-compose` from `^9.3.0` to `^9.3.1` (in
  `dependencies`) `@omnigraph/soap`: updated `graphql-scalars` from `^1.22.4` to `^2.0.1` (in
  `dependencies`) `@omnigraph/soap`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in
  `dependencies`) `@omnigraph/soap`: added `@graphql-mesh/transport-connect` at `^0.12.4` (in
  `dependencies`) `@omnigraph/soap`: removed `@graphql-mesh/transport-rest` (was `^0.12.4`) (from
  `dependencies`) `@omnigraph/soap`: removed `@graphql-mesh/transport-soap` (was `^0.13.3`) (from
  `dependencies`)

  `@omnigraph/sql`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in `dependencies`)
  `@omnigraph/sql`: updated `graphql-compose` from `^9.3.0` to `^9.3.1` (in `dependencies`)
  `@omnigraph/sql`: added `@graphql-mesh/string-interpolation` at `^0.5.18` (in `dependencies`)
  `@omnigraph/sql`: updated `mysql2` from `^3.14.0` to `^3.26.0` (in `dependencies`)

  `@omnigraph/thrift`: updated `@graphql-tools/utils` from `^13.2.2` to `^13.2.3` (in
  `dependencies`) `@omnigraph/thrift`: updated `@whatwg-node/fetch` from `^0.10.6` to `^0.12.1` (in
  `dependencies`) `@omnigraph/thrift`: updated `graphql-scalars` from `^1.22.4` to `^2.0.1` (in
  `dependencies`) `@omnigraph/thrift`: updated `thrift` from `^0.24.0` to `^0.25.0` (in
  `dependencies`) `@omnigraph/thrift`: added `@graphql-mesh/cross-helpers` at `^0.4.18` (in
  `dependencies`) `@omnigraph/thrift`: added `@graphql-mesh/string-interpolation` at `^0.5.18` (in
  `dependencies`) `@omnigraph/thrift`: added `@graphql-mesh/transport-connect` at `^0.12.4` (in
  `dependencies`) `@omnigraph/thrift`: removed `@graphql-mesh/transport-rest` (was `^0.12.4`) (from
  `dependencies`)

  `json-machete`: updated `@json-schema-tools/meta-schema` from `^1.7.5` to `^1.8.3` (in
  `dependencies`) `json-machete`: updated `url-join` from `^4.0.1` to `^6.0.0` (in `dependencies`)

- [#9862](https://github.com/ardatan/graphql-mesh/pull/9862)
  [`c1aa88e`](https://github.com/ardatan/graphql-mesh/commit/c1aa88eda5339764dbcc7a347ae6e459a61ff2ca)
  Thanks [@ardatan](https://github.com/ardatan)! - GraphQL 17 compatibility:

  - Stitching merger: re-mark the unified schema `assumeValid` after `stitchSchemas` (extendSchema
    clears the flag) so third-party schemas with interface/implementation deprecation mismatches
    (e.g. GitHub) still execute.
  - Connect transport: wire `coerceOutputValue` / `coerceInputValue` for `@regexp` / `@length` /
    Date scalars; read `variableValues.coerced` for OData `$expand` options.
  - JSON Schema / OpenAPI: coerce numeric enum defaults to enum keys and drop empty-string URL/email
    defaults so GraphQL 17 printing does not throw.
  - Mesh naming-convention: rewrite enum arg `default.literal` instead of clearing it.

- Updated dependencies
  [[`c472c2f`](https://github.com/ardatan/graphql-mesh/commit/c472c2f0f57655cefcafcd82ec448500895b982c),
  [`ef3897f`](https://github.com/ardatan/graphql-mesh/commit/ef3897fd8ec24a04a5006a637546207f00ca2128),
  [`ba37943`](https://github.com/ardatan/graphql-mesh/commit/ba379435f3d5cf5fcaacde4ff97eccedf31806bd),
  [`105bac3`](https://github.com/ardatan/graphql-mesh/commit/105bac39fb28d52ea98a0f683d47b674149fdf5b),
  [`61da679`](https://github.com/ardatan/graphql-mesh/commit/61da679fc946374cbb6e18c9de1f4b158df9cc88),
  [`f9b41bc`](https://github.com/ardatan/graphql-mesh/commit/f9b41bc23325f130e39244b1748ba4e7eecd2b4f),
  [`f9b41bc`](https://github.com/ardatan/graphql-mesh/commit/f9b41bc23325f130e39244b1748ba4e7eecd2b4f),
  [`c1aa88e`](https://github.com/ardatan/graphql-mesh/commit/c1aa88eda5339764dbcc7a347ae6e459a61ff2ca),
  [`080bc57`](https://github.com/ardatan/graphql-mesh/commit/080bc575d7f964fb219a797f903e77783f90966d),
  [`080bc57`](https://github.com/ardatan/graphql-mesh/commit/080bc575d7f964fb219a797f903e77783f90966d),
  [`080bc57`](https://github.com/ardatan/graphql-mesh/commit/080bc575d7f964fb219a797f903e77783f90966d),
  [`dc79228`](https://github.com/ardatan/graphql-mesh/commit/dc792289aca741ff81449c996ea38d50a5cb22cf),
  [`c1aa88e`](https://github.com/ardatan/graphql-mesh/commit/c1aa88eda5339764dbcc7a347ae6e459a61ff2ca),
  [`bb7fdc4`](https://github.com/ardatan/graphql-mesh/commit/bb7fdc4d4a9dbd188dbb4e0b0a3d42e8b575288b),
  [`a584bb7`](https://github.com/ardatan/graphql-mesh/commit/a584bb722b482e0cf71f2ef35f6c6c03166724d1),
  [`aed4169`](https://github.com/ardatan/graphql-mesh/commit/aed4169cbb9bcef41f4fbb17ecbc2530aa3ba6cc),
  [`107a31a`](https://github.com/ardatan/graphql-mesh/commit/107a31a07c9678f2691327662da4b97475f67434),
  [`c1aa88e`](https://github.com/ardatan/graphql-mesh/commit/c1aa88eda5339764dbcc7a347ae6e459a61ff2ca),
  [`a86eacb`](https://github.com/ardatan/graphql-mesh/commit/a86eacb12e47e8d343a771d5d27fbcb452070ca1),
  [`afe07c9`](https://github.com/ardatan/graphql-mesh/commit/afe07c9654cf75470d9acc594ccab28150d71e01)]:
  - @omnigraph/json-schema@0.113.0
  - @graphql-mesh/utils@0.108.0
  - @graphql-mesh/string-interpolation@0.6.0
  - @graphql-mesh/cross-helpers@0.4.19
  - @graphql-mesh/store@0.108.0
  - @graphql-mesh/types@0.108.0
  - json-machete@0.98.0

## 0.112.6

### Patch Changes

- Updated dependencies
  [[`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248),
  [`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248),
  [`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248),
  [`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248),
  [`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248)]:
  - @graphql-mesh/cross-helpers@0.4.18
  - @graphql-mesh/store@0.107.3
  - @graphql-mesh/types@0.107.3
  - @graphql-mesh/utils@0.107.3
  - @omnigraph/json-schema@0.112.6

## 0.112.5

### Patch Changes

- Updated dependencies
  [[`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c),
  [`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c),
  [`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c),
  [`58d3ab4`](https://github.com/ardatan/graphql-mesh/commit/58d3ab475a455ba4c924e07add6859b388783474),
  [`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c),
  [`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c),
  [`70ed549`](https://github.com/ardatan/graphql-mesh/commit/70ed549bca35da90d101255dacf7540d97d13a6e),
  [`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c)]:
  - @graphql-mesh/cross-helpers@0.4.17
  - @graphql-mesh/store@0.107.2
  - @graphql-mesh/types@0.107.2
  - @graphql-mesh/utils@0.107.2
  - @omnigraph/json-schema@0.112.5

## 0.112.4

### Patch Changes

- Updated dependencies
  [[`d6ba079`](https://github.com/ardatan/graphql-mesh/commit/d6ba0791d108c6b81cbf6adb4b85a83479fc91ca)]:
  - @omnigraph/json-schema@0.112.4

## 0.112.3

### Patch Changes

- Updated dependencies
  [[`c7f0f3f`](https://github.com/ardatan/graphql-mesh/commit/c7f0f3f264a2f50d2b949b1bff2c8af44b38465d),
  [`c7f0f3f`](https://github.com/ardatan/graphql-mesh/commit/c7f0f3f264a2f50d2b949b1bff2c8af44b38465d),
  [`1a6dc08`](https://github.com/ardatan/graphql-mesh/commit/1a6dc0817c5ecca54fca241cafe352c1a34c95f8)]:
  - @graphql-mesh/types@0.107.1
  - @omnigraph/json-schema@0.112.3
  - @graphql-mesh/store@0.107.1
  - @graphql-mesh/utils@0.107.1

## 0.112.2

### Patch Changes

- Updated dependencies
  [[`5eab022`](https://github.com/ardatan/graphql-mesh/commit/5eab022d93727898594e3a34060aa1e67a7b43b1)]:
  - @omnigraph/json-schema@0.112.2

## 0.112.1

### Patch Changes

- Updated dependencies
  [[`6f96258`](https://github.com/ardatan/graphql-mesh/commit/6f96258979b0d7181cc62dbb592a424171b90a6a),
  [`5040fe9`](https://github.com/ardatan/graphql-mesh/commit/5040fe9aa856dd8b7e209125b5ca0d83fd311df6),
  [`18cefe7`](https://github.com/ardatan/graphql-mesh/commit/18cefe715ff041633491ed9cdf4b2898f67caef2),
  [`6f96258`](https://github.com/ardatan/graphql-mesh/commit/6f96258979b0d7181cc62dbb592a424171b90a6a)]:
  - @omnigraph/json-schema@0.112.1
  - json-machete@0.97.8

## 0.112.0

### Patch Changes

- Updated dependencies
  [[`1849ec3`](https://github.com/ardatan/graphql-mesh/commit/1849ec31110a46cc53827d00596310881fd24695),
  [`1849ec3`](https://github.com/ardatan/graphql-mesh/commit/1849ec31110a46cc53827d00596310881fd24695),
  [`1849ec3`](https://github.com/ardatan/graphql-mesh/commit/1849ec31110a46cc53827d00596310881fd24695),
  [`1849ec3`](https://github.com/ardatan/graphql-mesh/commit/1849ec31110a46cc53827d00596310881fd24695),
  [`ab73b38`](https://github.com/ardatan/graphql-mesh/commit/ab73b383c4ef294891dda6c9c8598a9651494762),
  [`51b15f4`](https://github.com/ardatan/graphql-mesh/commit/51b15f445e07c8f8d892e0a21f0ae5b638ada74e)]:
  - @omnigraph/json-schema@0.112.0
  - @graphql-mesh/types@0.107.0
  - @graphql-mesh/store@0.107.0
  - @graphql-mesh/utils@0.107.0

## 0.111.0

### Patch Changes

- Updated dependencies
  [[`a7cbeef`](https://github.com/ardatan/graphql-mesh/commit/a7cbeef58ddea00c8f55630f943bbe8ea19bba26),
  [`cb846cb`](https://github.com/ardatan/graphql-mesh/commit/cb846cb178c7c5b8f8600ad9f23d12cb5092701c),
  [`e148b13`](https://github.com/ardatan/graphql-mesh/commit/e148b13d083683ed0f2589b23b8174b87a48d78e),
  [`07c7b8e`](https://github.com/ardatan/graphql-mesh/commit/07c7b8eb16138131aaa08e56adf577528874cc40)]:
  - @graphql-mesh/utils@0.106.0
  - @omnigraph/json-schema@0.111.0
  - @graphql-mesh/types@0.106.0
  - @graphql-mesh/store@0.106.0

## 0.110.1

### Patch Changes

- Updated dependencies
  [[`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08),
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08),
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08),
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08),
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08)]:
  - @graphql-mesh/cross-helpers@0.4.16
  - @graphql-mesh/store@0.105.1
  - @graphql-mesh/types@0.105.1
  - @graphql-mesh/utils@0.105.1
  - @omnigraph/json-schema@0.110.1

## 0.110.0

### Patch Changes

- Updated dependencies
  [[`b7def27`](https://github.com/ardatan/graphql-mesh/commit/b7def2769c68ce62b3c54c1b7282c3941715f94f)]:
  - @graphql-mesh/types@0.105.0
  - @graphql-mesh/store@0.105.0
  - @graphql-mesh/utils@0.105.0
  - @omnigraph/json-schema@0.110.0

## 0.109.44

### Patch Changes

- [#9465](https://github.com/ardatan/graphql-mesh/pull/9465)
  [`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9)
  Thanks [@zcag](https://github.com/zcag)! - dependencies updates:
  - Updated dependency
    [`@graphql-mesh/store@^0.104.39` ↗︎](https://www.npmjs.com/package/@graphql-mesh/store/v/0.104.39)
    (from `^0.104.38`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/string-interpolation@^0.5.17` ↗︎](https://www.npmjs.com/package/@graphql-mesh/string-interpolation/v/0.5.17)
    (from `^0.5.16`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/types@^0.104.29` ↗︎](https://www.npmjs.com/package/@graphql-mesh/types/v/0.104.29)
    (from `^0.104.28`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/utils@^0.104.37` ↗︎](https://www.npmjs.com/package/@graphql-mesh/utils/v/0.104.37)
    (from `^0.104.36`, in `dependencies`)
  - Updated dependency
    [`@omnigraph/json-schema@^0.109.42` ↗︎](https://www.npmjs.com/package/@omnigraph/json-schema/v/0.109.42)
    (from `^0.109.41`, in `dependencies`)
- Updated dependencies
  [[`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9),
  [`6282a71`](https://github.com/ardatan/graphql-mesh/commit/6282a71a56fe3d640e8d84f3459ad2ad7ab1edad),
  [`b28d9ec`](https://github.com/ardatan/graphql-mesh/commit/b28d9ec67ace89503fda762049b09111409b43bd),
  [`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9),
  [`6282a71`](https://github.com/ardatan/graphql-mesh/commit/6282a71a56fe3d640e8d84f3459ad2ad7ab1edad),
  [`b28d9ec`](https://github.com/ardatan/graphql-mesh/commit/b28d9ec67ace89503fda762049b09111409b43bd),
  [`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9),
  [`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9),
  [`59a2e76`](https://github.com/ardatan/graphql-mesh/commit/59a2e76f34757a4688705bd63be59e2945b2c6ad),
  [`6282a71`](https://github.com/ardatan/graphql-mesh/commit/6282a71a56fe3d640e8d84f3459ad2ad7ab1edad),
  [`b28d9ec`](https://github.com/ardatan/graphql-mesh/commit/b28d9ec67ace89503fda762049b09111409b43bd),
  [`1b0e3c4`](https://github.com/ardatan/graphql-mesh/commit/1b0e3c4dd5dcf46fa241f87322be368a9fba195a),
  [`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9),
  [`444fbbe`](https://github.com/ardatan/graphql-mesh/commit/444fbbe4c6d17a37d2f8eb0107408e508e86ac79),
  [`6282a71`](https://github.com/ardatan/graphql-mesh/commit/6282a71a56fe3d640e8d84f3459ad2ad7ab1edad),
  [`2c347d5`](https://github.com/ardatan/graphql-mesh/commit/2c347d50c64f76cc61ba8d70184b45f1c14ba809),
  [`b28d9ec`](https://github.com/ardatan/graphql-mesh/commit/b28d9ec67ace89503fda762049b09111409b43bd),
  [`1b0e3c4`](https://github.com/ardatan/graphql-mesh/commit/1b0e3c4dd5dcf46fa241f87322be368a9fba195a),
  [`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9),
  [`aacbb2e`](https://github.com/ardatan/graphql-mesh/commit/aacbb2e73e8e312171f061f6c939bc67ab0d242f),
  [`6282a71`](https://github.com/ardatan/graphql-mesh/commit/6282a71a56fe3d640e8d84f3459ad2ad7ab1edad),
  [`b28d9ec`](https://github.com/ardatan/graphql-mesh/commit/b28d9ec67ace89503fda762049b09111409b43bd),
  [`1b0e3c4`](https://github.com/ardatan/graphql-mesh/commit/1b0e3c4dd5dcf46fa241f87322be368a9fba195a),
  [`4c56adc`](https://github.com/ardatan/graphql-mesh/commit/4c56adc1bcc5d4179444b56d9ce2d46de6b81c91)]:
  - @graphql-mesh/cross-helpers@0.4.15
  - @graphql-mesh/store@0.104.40
  - @graphql-mesh/string-interpolation@0.5.18
  - @graphql-mesh/types@0.104.30
  - @graphql-mesh/utils@0.104.38
  - @omnigraph/json-schema@0.109.43

## 0.109.43

### Patch Changes

- Updated dependencies
  [[`0b0b74c`](https://github.com/ardatan/graphql-mesh/commit/0b0b74cf7691315aa86d16b644c5a523c147d44c),
  [`06c0dee`](https://github.com/ardatan/graphql-mesh/commit/06c0deed78c53a092b423a8ca360515105127d10),
  [`1da4b45`](https://github.com/ardatan/graphql-mesh/commit/1da4b4592fb8611c90004419a4362fefac51d63f),
  [`fa18e2d`](https://github.com/ardatan/graphql-mesh/commit/fa18e2dcb672c844274c6a0bef62a2f548402cfa),
  [`1da4b45`](https://github.com/ardatan/graphql-mesh/commit/1da4b4592fb8611c90004419a4362fefac51d63f),
  [`fa18e2d`](https://github.com/ardatan/graphql-mesh/commit/fa18e2dcb672c844274c6a0bef62a2f548402cfa),
  [`1da4b45`](https://github.com/ardatan/graphql-mesh/commit/1da4b4592fb8611c90004419a4362fefac51d63f),
  [`fa18e2d`](https://github.com/ardatan/graphql-mesh/commit/fa18e2dcb672c844274c6a0bef62a2f548402cfa),
  [`c5aff34`](https://github.com/ardatan/graphql-mesh/commit/c5aff3416044c8deffb797edd37e079a3aa804ce),
  [`7cfc2a0`](https://github.com/ardatan/graphql-mesh/commit/7cfc2a0a04407313b464420851ebee0a40bbc2d3)]:
  - @graphql-mesh/store@0.104.39
  - @graphql-mesh/string-interpolation@0.5.17
  - @graphql-mesh/types@0.104.29
  - @graphql-mesh/utils@0.104.37
  - @omnigraph/json-schema@0.109.42

## 0.109.42

### Patch Changes

- Updated dependencies
  [[`3aabd36`](https://github.com/ardatan/graphql-mesh/commit/3aabd36e7a6b5573e985e2836c624e0ab3a6b08c)]:
  - @omnigraph/json-schema@0.109.41

## 0.109.41

### Patch Changes

- Updated dependencies
  [[`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4),
  [`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4),
  [`8c7b764`](https://github.com/ardatan/graphql-mesh/commit/8c7b764dbd84356244f6e84dc36b7a3c1fc37a71),
  [`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4),
  [`8c7b764`](https://github.com/ardatan/graphql-mesh/commit/8c7b764dbd84356244f6e84dc36b7a3c1fc37a71),
  [`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4),
  [`8c7b764`](https://github.com/ardatan/graphql-mesh/commit/8c7b764dbd84356244f6e84dc36b7a3c1fc37a71),
  [`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4),
  [`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4)]:
  - @graphql-mesh/cross-helpers@0.4.14
  - @graphql-mesh/store@0.104.38
  - @graphql-mesh/types@0.104.28
  - @graphql-mesh/utils@0.104.36
  - @omnigraph/json-schema@0.109.40

## 0.109.40

### Patch Changes

- Updated dependencies
  [[`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5),
  [`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5),
  [`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5),
  [`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5),
  [`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5),
  [`e322e3b`](https://github.com/ardatan/graphql-mesh/commit/e322e3bddfaec9752ee2ae1e05c6568e45e2263d)]:
  - @graphql-mesh/cross-helpers@0.4.13
  - @graphql-mesh/store@0.104.37
  - @graphql-mesh/types@0.104.27
  - @graphql-mesh/utils@0.104.35
  - @omnigraph/json-schema@0.109.39

## 0.109.39

### Patch Changes

- Updated dependencies
  [[`95a2d10`](https://github.com/ardatan/graphql-mesh/commit/95a2d10aa98bf5818debb7e1a21d493cea6dada2),
  [`95a2d10`](https://github.com/ardatan/graphql-mesh/commit/95a2d10aa98bf5818debb7e1a21d493cea6dada2),
  [`95a2d10`](https://github.com/ardatan/graphql-mesh/commit/95a2d10aa98bf5818debb7e1a21d493cea6dada2)]:
  - @graphql-mesh/types@0.104.26
  - @graphql-mesh/utils@0.104.34
  - @omnigraph/json-schema@0.109.38
  - @graphql-mesh/store@0.104.36

## 0.109.38

### Patch Changes

- Updated dependencies
  [[`46d8eed`](https://github.com/ardatan/graphql-mesh/commit/46d8eed3af7a7531e744da1d6b3449c332e3abb1)]:
  - @graphql-mesh/utils@0.104.33
  - @graphql-mesh/store@0.104.35
  - @omnigraph/json-schema@0.109.37

## 0.109.37

### Patch Changes

- Updated dependencies
  [[`94fbfbd`](https://github.com/ardatan/graphql-mesh/commit/94fbfbd41d56cfba3d11a7c3dc21b200a1f89069)]:
  - @graphql-mesh/string-interpolation@0.5.16
  - @graphql-mesh/utils@0.104.32
  - @omnigraph/json-schema@0.109.36
  - @graphql-mesh/store@0.104.34

## 0.109.36

### Patch Changes

- Updated dependencies
  [[`339c32c`](https://github.com/ardatan/graphql-mesh/commit/339c32c44b5dfbc810c0cf3455b2ff068b5c5b00)]:
  - @graphql-mesh/string-interpolation@0.5.15
  - @graphql-mesh/utils@0.104.31
  - @omnigraph/json-schema@0.109.35
  - @graphql-mesh/store@0.104.33

## 0.109.35

### Patch Changes

- Updated dependencies
  [[`3ad6a00`](https://github.com/ardatan/graphql-mesh/commit/3ad6a005a9daa1f93a4286dc3d240acd1059f53f),
  [`3ad6a00`](https://github.com/ardatan/graphql-mesh/commit/3ad6a005a9daa1f93a4286dc3d240acd1059f53f)]:
  - @graphql-mesh/string-interpolation@0.5.14
  - @omnigraph/json-schema@0.109.34
  - @graphql-mesh/utils@0.104.30
  - @graphql-mesh/store@0.104.32

## 0.109.34

### Patch Changes

- Updated dependencies
  [[`13af2ff`](https://github.com/ardatan/graphql-mesh/commit/13af2ff997cc63953ff50198d1851f8b7101c292),
  [`62c1082`](https://github.com/ardatan/graphql-mesh/commit/62c1082c0c4916e0d6cabfd98fba136a4e549562)]:
  - @graphql-mesh/string-interpolation@0.5.13
  - json-machete@0.97.7
  - @graphql-mesh/utils@0.104.29
  - @omnigraph/json-schema@0.109.33
  - @graphql-mesh/store@0.104.31

## 0.109.33

### Patch Changes

- Updated dependencies
  [[`300aea0`](https://github.com/ardatan/graphql-mesh/commit/300aea0f32edb9da7a13562fbec35bf31fb40a91),
  [`300aea0`](https://github.com/ardatan/graphql-mesh/commit/300aea0f32edb9da7a13562fbec35bf31fb40a91),
  [`300aea0`](https://github.com/ardatan/graphql-mesh/commit/300aea0f32edb9da7a13562fbec35bf31fb40a91)]:
  - @graphql-mesh/types@0.104.25
  - @graphql-mesh/utils@0.104.28
  - @omnigraph/json-schema@0.109.32
  - @graphql-mesh/store@0.104.30

## 0.109.32

### Patch Changes

- Updated dependencies
  [[`2c80833`](https://github.com/ardatan/graphql-mesh/commit/2c80833a1a11531aa37d35f9e64d9e97e1c6d728),
  [`2c80833`](https://github.com/ardatan/graphql-mesh/commit/2c80833a1a11531aa37d35f9e64d9e97e1c6d728),
  [`2c80833`](https://github.com/ardatan/graphql-mesh/commit/2c80833a1a11531aa37d35f9e64d9e97e1c6d728)]:
  - @graphql-mesh/types@0.104.24
  - @graphql-mesh/utils@0.104.27
  - @omnigraph/json-schema@0.109.31
  - @graphql-mesh/store@0.104.29

## 0.109.31

### Patch Changes

- Updated dependencies
  [[`5d38d11`](https://github.com/ardatan/graphql-mesh/commit/5d38d11174172e27f3f0fd7588a83d481117d96c)]:
  - @graphql-mesh/string-interpolation@0.5.12
  - @graphql-mesh/utils@0.104.26
  - @omnigraph/json-schema@0.109.30
  - @graphql-mesh/store@0.104.28

## 0.109.30

### Patch Changes

- Updated dependencies
  [[`4f81520`](https://github.com/ardatan/graphql-mesh/commit/4f815200bde9abc509e6ce94a755b4eda333a112)]:
  - @graphql-mesh/types@0.104.23
  - @graphql-mesh/store@0.104.27
  - @graphql-mesh/utils@0.104.25
  - @omnigraph/json-schema@0.109.29

## 0.109.29

### Patch Changes

- Updated dependencies
  [[`0664ddb`](https://github.com/ardatan/graphql-mesh/commit/0664ddba78476e90f38560b55fcb88410cdfa72d)]:
  - @omnigraph/json-schema@0.109.28

## 0.109.28

### Patch Changes

- Updated dependencies
  [[`a442cbe`](https://github.com/ardatan/graphql-mesh/commit/a442cbe66898dcc5ddb2451e268176fa4cd97633),
  [`a442cbe`](https://github.com/ardatan/graphql-mesh/commit/a442cbe66898dcc5ddb2451e268176fa4cd97633),
  [`a442cbe`](https://github.com/ardatan/graphql-mesh/commit/a442cbe66898dcc5ddb2451e268176fa4cd97633),
  [`080aca9`](https://github.com/ardatan/graphql-mesh/commit/080aca90b3d102791d01ee4d3a9405dacadb06da)]:
  - @graphql-mesh/types@0.104.22
  - @graphql-mesh/utils@0.104.24
  - @omnigraph/json-schema@0.109.27
  - @graphql-mesh/store@0.104.26

## 0.109.27

### Patch Changes

- Updated dependencies
  [[`ec81ee4`](https://github.com/ardatan/graphql-mesh/commit/ec81ee4927ffb9a9e3cd450d822d453338f5b1c5),
  [`9d8b2b0`](https://github.com/ardatan/graphql-mesh/commit/9d8b2b05544d5238ad9d87837fd909cdccd547dd)]:
  - @omnigraph/json-schema@0.109.26

## 0.109.26

### Patch Changes

- Updated dependencies
  [[`d213cd9`](https://github.com/ardatan/graphql-mesh/commit/d213cd912412c65602120243094795c9a1b5a28e),
  [`d213cd9`](https://github.com/ardatan/graphql-mesh/commit/d213cd912412c65602120243094795c9a1b5a28e),
  [`ce55a45`](https://github.com/ardatan/graphql-mesh/commit/ce55a454c6a66f25b4f32a5e874cd6053a476da2),
  [`d213cd9`](https://github.com/ardatan/graphql-mesh/commit/d213cd912412c65602120243094795c9a1b5a28e)]:
  - @graphql-mesh/types@0.104.21
  - @graphql-mesh/utils@0.104.23
  - @omnigraph/json-schema@0.109.25
  - @graphql-mesh/store@0.104.25

## 0.109.25

### Patch Changes

- Updated dependencies
  [[`c632d70`](https://github.com/ardatan/graphql-mesh/commit/c632d70d15061cbd906257aba80298665685e361),
  [`a14d9c4`](https://github.com/ardatan/graphql-mesh/commit/a14d9c4186be0f14b01c03f3ff91f5823347f228),
  [`6c65df7`](https://github.com/ardatan/graphql-mesh/commit/6c65df7a99baf36f6c5d07d2bcd14fa2166b4909),
  [`6c65df7`](https://github.com/ardatan/graphql-mesh/commit/6c65df7a99baf36f6c5d07d2bcd14fa2166b4909),
  [`6c65df7`](https://github.com/ardatan/graphql-mesh/commit/6c65df7a99baf36f6c5d07d2bcd14fa2166b4909),
  [`6e3779c`](https://github.com/ardatan/graphql-mesh/commit/6e3779c7672c582e7a53779669300d0f3c8c5d95),
  [`181937f`](https://github.com/ardatan/graphql-mesh/commit/181937f9a506ac12c83fad959caee3f432f3f15a)]:
  - @graphql-mesh/store@0.104.24
  - @graphql-mesh/types@0.104.20
  - @graphql-mesh/utils@0.104.22
  - @omnigraph/json-schema@0.109.24

## 0.109.24

### Patch Changes

- Updated dependencies
  [[`2410c44`](https://github.com/ardatan/graphql-mesh/commit/2410c44712ecc0d2e3f7eaaa03d854a32dc847de),
  [`0028f3b`](https://github.com/ardatan/graphql-mesh/commit/0028f3bf555488ac91d3d92ac9bb33911fb79904)]:
  - @omnigraph/json-schema@0.109.23
  - @graphql-mesh/string-interpolation@0.5.11
  - @graphql-mesh/utils@0.104.21
  - @graphql-mesh/store@0.104.23

## 0.109.23

### Patch Changes

- Updated dependencies
  [[`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`3f91b5a`](https://github.com/ardatan/graphql-mesh/commit/3f91b5a5ca6dcb470e0e3897dd96c607f6e358c8),
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`3f91b5a`](https://github.com/ardatan/graphql-mesh/commit/3f91b5a5ca6dcb470e0e3897dd96c607f6e358c8),
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`3f91b5a`](https://github.com/ardatan/graphql-mesh/commit/3f91b5a5ca6dcb470e0e3897dd96c607f6e358c8)]:
  - @graphql-mesh/cross-helpers@0.4.12
  - @graphql-mesh/store@0.104.22
  - @graphql-mesh/types@0.104.19
  - @graphql-mesh/utils@0.104.20
  - @omnigraph/json-schema@0.109.22

## 0.109.22

### Patch Changes

- Updated dependencies
  [[`30e8e32`](https://github.com/ardatan/graphql-mesh/commit/30e8e324ca3e011530c3d6f61856f6dd69b582e9)]:
  - @graphql-mesh/string-interpolation@0.5.10
  - @graphql-mesh/utils@0.104.19
  - @omnigraph/json-schema@0.109.21
  - @graphql-mesh/store@0.104.21

## 0.109.21

### Patch Changes

- Updated dependencies
  [[`6f8bba6`](https://github.com/ardatan/graphql-mesh/commit/6f8bba61d7a9ffdb2c97a18707a68efa56d9fea8),
  [`4dea313`](https://github.com/ardatan/graphql-mesh/commit/4dea3139deaa6a5e81cd67d5b24d3515e4af7564),
  [`0a2a0bc`](https://github.com/ardatan/graphql-mesh/commit/0a2a0bc053c7f6ede3fa33bc1d4f751b0b6422f5)]:
  - @graphql-mesh/store@0.104.20
  - @omnigraph/json-schema@0.109.20

## 0.109.20

### Patch Changes

- Updated dependencies
  [[`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2),
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2),
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2),
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2),
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2)]:
  - @graphql-mesh/cross-helpers@0.4.11
  - @graphql-mesh/store@0.104.19
  - @graphql-mesh/types@0.104.18
  - @graphql-mesh/utils@0.104.18
  - @omnigraph/json-schema@0.109.19

## 0.109.19

### Patch Changes

- Updated dependencies
  [[`3987b80`](https://github.com/ardatan/graphql-mesh/commit/3987b80a7e8bbeb3fc65360ac6d4a96587cdb4e6),
  [`3987b80`](https://github.com/ardatan/graphql-mesh/commit/3987b80a7e8bbeb3fc65360ac6d4a96587cdb4e6),
  [`3987b80`](https://github.com/ardatan/graphql-mesh/commit/3987b80a7e8bbeb3fc65360ac6d4a96587cdb4e6)]:
  - @graphql-mesh/types@0.104.17
  - @graphql-mesh/utils@0.104.17
  - @omnigraph/json-schema@0.109.18
  - @graphql-mesh/store@0.104.18

## 0.109.18

### Patch Changes

- Updated dependencies
  [[`da07ed0`](https://github.com/ardatan/graphql-mesh/commit/da07ed0ffd6d1637d86229f389a394ca3f7270f2),
  [`c9af42d`](https://github.com/ardatan/graphql-mesh/commit/c9af42d8be4a9009d2bd7fdbb7608d9904afb6f9)]:
  - @graphql-mesh/store@0.104.17

## 0.109.17

### Patch Changes

- Updated dependencies
  [[`e920bb2`](https://github.com/ardatan/graphql-mesh/commit/e920bb238e7a793cdf6228ffc9089ec2f407cdb6),
  [`bb42d37`](https://github.com/ardatan/graphql-mesh/commit/bb42d37196e37c18289699db1a57aa3efd9a8a88),
  [`bb42d37`](https://github.com/ardatan/graphql-mesh/commit/bb42d37196e37c18289699db1a57aa3efd9a8a88)]:
  - @graphql-mesh/store@0.104.16
  - @graphql-mesh/types@0.104.16
  - @graphql-mesh/utils@0.104.16
  - @omnigraph/json-schema@0.109.17

## 0.109.16

### Patch Changes

- Updated dependencies
  [[`b077f20`](https://github.com/ardatan/graphql-mesh/commit/b077f2014379934deee9803adbed754926550098)]:
  - @graphql-mesh/types@0.104.15
  - @graphql-mesh/store@0.104.15
  - @graphql-mesh/utils@0.104.15
  - @omnigraph/json-schema@0.109.16

## 0.109.15

### Patch Changes

- Updated dependencies
  [[`1db3c6b`](https://github.com/ardatan/graphql-mesh/commit/1db3c6bc7e1b88e246b4e27562072312ea2bd266)]:
  - @graphql-mesh/types@0.104.14
  - @graphql-mesh/store@0.104.14
  - @graphql-mesh/utils@0.104.14
  - @omnigraph/json-schema@0.109.15

## 0.109.14

### Patch Changes

- Updated dependencies
  [[`f7ce86c`](https://github.com/ardatan/graphql-mesh/commit/f7ce86c86a170dc62ac88caea4a6ad6979249571),
  [`dfc6bc1`](https://github.com/ardatan/graphql-mesh/commit/dfc6bc10769092e6e44bf93a516f8d4e3dd1c681),
  [`dfc6bc1`](https://github.com/ardatan/graphql-mesh/commit/dfc6bc10769092e6e44bf93a516f8d4e3dd1c681),
  [`dfc6bc1`](https://github.com/ardatan/graphql-mesh/commit/dfc6bc10769092e6e44bf93a516f8d4e3dd1c681),
  [`865b000`](https://github.com/ardatan/graphql-mesh/commit/865b000024850b1d98fe39244e8eb432e4c04d38)]:
  - @graphql-mesh/string-interpolation@0.5.9
  - @graphql-mesh/types@0.104.13
  - @graphql-mesh/utils@0.104.13
  - @omnigraph/json-schema@0.109.14
  - @graphql-mesh/store@0.104.13

## 0.109.13

### Patch Changes

- Updated dependencies
  [[`ffec6e7`](https://github.com/ardatan/graphql-mesh/commit/ffec6e7ae007b7019a895d4dbee79177a4a0a13e)]:
  - @graphql-mesh/utils@0.104.12
  - @omnigraph/json-schema@0.109.13
  - @graphql-mesh/store@0.104.12
  - @graphql-mesh/types@0.104.12

## 0.109.12

### Patch Changes

- Updated dependencies
  [[`d61faf0`](https://github.com/ardatan/graphql-mesh/commit/d61faf0370969cbd83acf04f4ca2f1c9253cc0e7)]:
  - @graphql-mesh/utils@0.104.11
  - @graphql-mesh/store@0.104.11
  - @omnigraph/json-schema@0.109.12
  - @graphql-mesh/types@0.104.11

## 0.109.11

### Patch Changes

- Updated dependencies
  [[`7852ccd`](https://github.com/ardatan/graphql-mesh/commit/7852ccde178e590740d533fcfc29dd1f74a91859),
  [`7852ccd`](https://github.com/ardatan/graphql-mesh/commit/7852ccde178e590740d533fcfc29dd1f74a91859)]:
  - @graphql-mesh/utils@0.104.10
  - @graphql-mesh/store@0.104.10
  - @omnigraph/json-schema@0.109.11
  - @graphql-mesh/types@0.104.10

## 0.109.10

### Patch Changes

- Updated dependencies
  [[`0c18fe1`](https://github.com/ardatan/graphql-mesh/commit/0c18fe12b1d92af006e945b19e9207cb16a1ee7e)]:
  - @graphql-mesh/types@0.104.9
  - @graphql-mesh/utils@0.104.9
  - @graphql-mesh/store@0.104.9
  - @omnigraph/json-schema@0.109.10

## 0.109.9

### Patch Changes

- Updated dependencies
  [[`fb6e935`](https://github.com/ardatan/graphql-mesh/commit/fb6e935c059d1508f60c7e1105df865a76aeec07),
  [`fb6e935`](https://github.com/ardatan/graphql-mesh/commit/fb6e935c059d1508f60c7e1105df865a76aeec07),
  [`fb6e935`](https://github.com/ardatan/graphql-mesh/commit/fb6e935c059d1508f60c7e1105df865a76aeec07)]:
  - @graphql-mesh/types@0.104.8
  - @omnigraph/json-schema@0.109.9
  - @graphql-mesh/utils@0.104.8
  - @graphql-mesh/store@0.104.8

## 0.109.8

### Patch Changes

- Updated dependencies
  [[`c37c23b`](https://github.com/ardatan/graphql-mesh/commit/c37c23bae7f95ea4580b66c57c7e160a485614cf)]:
  - @graphql-mesh/types@0.104.7
  - @graphql-mesh/utils@0.104.7
  - @graphql-mesh/store@0.104.7
  - @omnigraph/json-schema@0.109.8

## 0.109.7

### Patch Changes

- Updated dependencies
  [[`e2666bc`](https://github.com/ardatan/graphql-mesh/commit/e2666bc151e63f319fe65d2f3e18bdfe1e305b2a)]:
  - @graphql-mesh/utils@0.104.6
  - @graphql-mesh/store@0.104.6
  - @omnigraph/json-schema@0.109.7
  - @graphql-mesh/types@0.104.6

## 0.109.6

### Patch Changes

- Updated dependencies
  [[`9d61d75`](https://github.com/ardatan/graphql-mesh/commit/9d61d75c462a577b5fa4fe3285370abb6ea064c8)]:
  - @graphql-mesh/utils@0.104.5
  - @graphql-mesh/store@0.104.5
  - @omnigraph/json-schema@0.109.6
  - @graphql-mesh/types@0.104.5

## 0.109.5

### Patch Changes

- Updated dependencies
  [[`6b4c546`](https://github.com/ardatan/graphql-mesh/commit/6b4c5467285d502940316eb430c292e52fb928f2)]:
  - @graphql-mesh/types@0.104.4
  - @graphql-mesh/store@0.104.4
  - @graphql-mesh/utils@0.104.4
  - @omnigraph/json-schema@0.109.5

## 0.109.4

### Patch Changes

- Updated dependencies
  [[`0af3d0c`](https://github.com/ardatan/graphql-mesh/commit/0af3d0c77a0226b4f2339ba46012b3e00c13e65c),
  [`0af3d0c`](https://github.com/ardatan/graphql-mesh/commit/0af3d0c77a0226b4f2339ba46012b3e00c13e65c),
  [`0af3d0c`](https://github.com/ardatan/graphql-mesh/commit/0af3d0c77a0226b4f2339ba46012b3e00c13e65c)]:
  - @graphql-mesh/utils@0.104.3
  - @omnigraph/json-schema@0.109.4
  - @graphql-mesh/store@0.104.3
  - @graphql-mesh/types@0.104.3

## 0.109.3

### Patch Changes

- Updated dependencies
  [[`1b5d072`](https://github.com/ardatan/graphql-mesh/commit/1b5d07211e2e67bc939f1def3d19c45a7a4eb28b)]:
  - @graphql-mesh/utils@0.104.2
  - @graphql-mesh/store@0.104.2
  - @omnigraph/json-schema@0.109.3
  - @graphql-mesh/types@0.104.2

## 0.109.2

### Patch Changes

- Updated dependencies []:
  - @omnigraph/json-schema@0.109.2

## 0.109.1

### Patch Changes

- Updated dependencies
  [[`b6c083c`](https://github.com/ardatan/graphql-mesh/commit/b6c083ce9e9305874cf847246fefda3fe068e8b4),
  [`f416982`](https://github.com/ardatan/graphql-mesh/commit/f4169823bce2abf093bd53249d1d1208ea459a5d)]:
  - @graphql-mesh/utils@0.104.1
  - @graphql-mesh/store@0.104.1
  - @omnigraph/json-schema@0.109.1
  - @graphql-mesh/types@0.104.1

## 0.109.0

### Patch Changes

- Updated dependencies
  [[`4528794`](https://github.com/ardatan/graphql-mesh/commit/45287948dbfbe07c3f60f9c36253099c549207d9),
  [`4528794`](https://github.com/ardatan/graphql-mesh/commit/45287948dbfbe07c3f60f9c36253099c549207d9)]:
  - @graphql-mesh/utils@0.104.0
  - @graphql-mesh/store@0.104.0
  - @omnigraph/json-schema@0.109.0
  - @graphql-mesh/types@0.104.0

## 0.108.24

### Patch Changes

- Updated dependencies
  [[`903124f`](https://github.com/ardatan/graphql-mesh/commit/903124f8245a518aac50ef8d0eff2fef01a206f2)]:
  - @graphql-mesh/utils@0.103.21
  - @graphql-mesh/store@0.103.21
  - @omnigraph/json-schema@0.108.23
  - @graphql-mesh/types@0.103.21

## 0.108.23

### Patch Changes

- Updated dependencies
  [[`3f5e0a1`](https://github.com/ardatan/graphql-mesh/commit/3f5e0a13c8a07bd68ec19e4da94f34030cc7d3dc)]:
  - @graphql-mesh/utils@0.103.20
  - @graphql-mesh/store@0.103.20
  - @omnigraph/json-schema@0.108.22
  - @graphql-mesh/types@0.103.20

## 0.108.22

### Patch Changes

- Updated dependencies
  [[`d9cf1d3`](https://github.com/ardatan/graphql-mesh/commit/d9cf1d389c6d685a9d6cc50ff4be03380fd085f1)]:
  - @graphql-mesh/types@0.103.19
  - @graphql-mesh/store@0.103.19
  - @graphql-mesh/utils@0.103.19
  - @omnigraph/json-schema@0.108.21

## 0.108.21

### Patch Changes

- Updated dependencies
  [[`ab0863b`](https://github.com/ardatan/graphql-mesh/commit/ab0863ba367552e4b1ced1063ae7cb3a5f81b3b2),
  [`ab0863b`](https://github.com/ardatan/graphql-mesh/commit/ab0863ba367552e4b1ced1063ae7cb3a5f81b3b2)]:
  - @graphql-mesh/utils@0.103.18
  - @omnigraph/json-schema@0.108.20
  - @graphql-mesh/store@0.103.18
  - @graphql-mesh/types@0.103.18

## 0.108.20

### Patch Changes

- Updated dependencies
  [[`eee582a`](https://github.com/ardatan/graphql-mesh/commit/eee582a4cf78d8f7b0e303b522e6a97bd0ad4f2a)]:
  - @graphql-mesh/utils@0.103.17
  - @graphql-mesh/store@0.103.17
  - @omnigraph/json-schema@0.108.19
  - @graphql-mesh/types@0.103.17

## 0.108.19

### Patch Changes

- Updated dependencies
  [[`b44f8b7`](https://github.com/ardatan/graphql-mesh/commit/b44f8b7a413c8adb213b22fb8a243ca6aa06d2bd)]:
  - @omnigraph/json-schema@0.108.18
  - @graphql-mesh/types@0.103.16
  - @graphql-mesh/utils@0.103.16
  - @graphql-mesh/store@0.103.16

## 0.108.18

### Patch Changes

- Updated dependencies
  [[`b5c05c4`](https://github.com/ardatan/graphql-mesh/commit/b5c05c4c5862525c76d69e8c166e71378f69bda0)]:
  - @graphql-mesh/types@0.103.15
  - @graphql-mesh/store@0.103.15
  - @graphql-mesh/utils@0.103.15
  - @omnigraph/json-schema@0.108.17

## 0.108.17

### Patch Changes

- Updated dependencies
  [[`fc44a1e`](https://github.com/ardatan/graphql-mesh/commit/fc44a1e66c8bc8f27dc7e5e642031d17d75c0db8)]:
  - @graphql-mesh/types@0.103.14
  - @graphql-mesh/store@0.103.14
  - @graphql-mesh/utils@0.103.14
  - @omnigraph/json-schema@0.108.16

## 0.108.16

### Patch Changes

- Updated dependencies
  [[`ce5e094`](https://github.com/ardatan/graphql-mesh/commit/ce5e0941e5a9445a0844d7225cf950a813011e9a),
  [`ce5e094`](https://github.com/ardatan/graphql-mesh/commit/ce5e0941e5a9445a0844d7225cf950a813011e9a),
  [`ce5e094`](https://github.com/ardatan/graphql-mesh/commit/ce5e0941e5a9445a0844d7225cf950a813011e9a),
  [`ce5e094`](https://github.com/ardatan/graphql-mesh/commit/ce5e0941e5a9445a0844d7225cf950a813011e9a),
  [`ce5e094`](https://github.com/ardatan/graphql-mesh/commit/ce5e0941e5a9445a0844d7225cf950a813011e9a)]:
  - @graphql-mesh/cross-helpers@0.4.10
  - @graphql-mesh/store@0.103.13
  - @graphql-mesh/types@0.103.13
  - @graphql-mesh/utils@0.103.13
  - @omnigraph/json-schema@0.108.15

## 0.108.15

### Patch Changes

- Updated dependencies []:
  - @omnigraph/json-schema@0.108.14

## 0.108.14

### Patch Changes

- Updated dependencies
  [[`5180b06`](https://github.com/ardatan/graphql-mesh/commit/5180b068568042e764558a19194b8bae69354fe2),
  [`c54e361`](https://github.com/ardatan/graphql-mesh/commit/c54e36110256541e03380b0d537085848169116b),
  [`78c202e`](https://github.com/ardatan/graphql-mesh/commit/78c202ef8824607e27de1dcc5076c82a02ef86cd)]:
  - @graphql-mesh/utils@0.103.12
  - @graphql-mesh/types@0.103.12
  - @graphql-mesh/string-interpolation@0.5.8
  - @graphql-mesh/store@0.103.12
  - @omnigraph/json-schema@0.108.13

## 0.108.13

### Patch Changes

- [#8270](https://github.com/ardatan/graphql-mesh/pull/8270)
  [`d3656b6`](https://github.com/ardatan/graphql-mesh/commit/d3656b60fe47c74122e9dfad28273426b07b42ab)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-mesh/string-interpolation@^0.5.7` ↗︎](https://www.npmjs.com/package/@graphql-mesh/string-interpolation/v/0.5.7)
    (from `0.5.7`, in `dependencies`)
  - Updated dependency
    [`@json-schema-tools/meta-schema@^1.7.5` ↗︎](https://www.npmjs.com/package/@json-schema-tools/meta-schema/v/1.7.5)
    (from `1.7.5`, in `dependencies`)
  - Updated dependency
    [`@omnigraph/json-schema@^0.108.11` ↗︎](https://www.npmjs.com/package/@omnigraph/json-schema/v/0.108.11)
    (from `0.108.11`, in `dependencies`)
  - Updated dependency
    [`graphql-compose@^9.1.0` ↗︎](https://www.npmjs.com/package/graphql-compose/v/9.1.0) (from
    `9.1.0`, in `dependencies`)
  - Updated dependency
    [`json-machete@^0.97.5` ↗︎](https://www.npmjs.com/package/json-machete/v/0.97.5) (from `0.97.5`,
    in `dependencies`)
- Updated dependencies
  [[`2ff45ed`](https://github.com/ardatan/graphql-mesh/commit/2ff45ed06c9d0eb717b619e761a8918c97c1a434),
  [`d3656b6`](https://github.com/ardatan/graphql-mesh/commit/d3656b60fe47c74122e9dfad28273426b07b42ab),
  [`d3656b6`](https://github.com/ardatan/graphql-mesh/commit/d3656b60fe47c74122e9dfad28273426b07b42ab)]:
  - @omnigraph/json-schema@0.108.12
  - json-machete@0.97.6

## 0.108.12

### Patch Changes

- [#8251](https://github.com/ardatan/graphql-mesh/pull/8251)
  [`7f223d5`](https://github.com/ardatan/graphql-mesh/commit/7f223d5ccf86fc43016350220506b7e9e50a8909)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`graphql-compose@9.1.0` ↗︎](https://www.npmjs.com/package/graphql-compose/v/9.1.0) (from
    `9.0.11`, in `dependencies`)

## 0.108.11

### Patch Changes

- Updated dependencies
  [[`3fc1f3e`](https://github.com/ardatan/graphql-mesh/commit/3fc1f3e046c02107d7fecf367756c7196fbe6ce1),
  [`4011203`](https://github.com/ardatan/graphql-mesh/commit/40112034a2e248eda94883a39a3f8682189f4288)]:
  - @graphql-mesh/types@0.103.11
  - @graphql-mesh/utils@0.103.11
  - @graphql-mesh/store@0.103.11
  - @omnigraph/json-schema@0.108.11

## 0.108.10

### Patch Changes

- Updated dependencies
  [[`b750a41`](https://github.com/ardatan/graphql-mesh/commit/b750a410c082d64a04f21023790f2ff2c46f5eb9)]:
  - @graphql-mesh/utils@0.103.10
  - @graphql-mesh/store@0.103.10
  - @omnigraph/json-schema@0.108.10
  - @graphql-mesh/types@0.103.10

## 0.108.9

### Patch Changes

- Updated dependencies
  [[`10ba2c4`](https://github.com/ardatan/graphql-mesh/commit/10ba2c42549dacff9c4e6be87ee50b608be62ddc)]:
  - @graphql-mesh/utils@0.103.9
  - @graphql-mesh/store@0.103.9
  - @omnigraph/json-schema@0.108.9
  - @graphql-mesh/types@0.103.9

## 0.108.8

### Patch Changes

- [#8082](https://github.com/ardatan/graphql-mesh/pull/8082)
  [`93fb364`](https://github.com/ardatan/graphql-mesh/commit/93fb3643d90c52084725d79b586ace8ecd570911)
  Thanks [@ardatan](https://github.com/ardatan)! - Import enhancements

- Updated dependencies
  [[`93fb364`](https://github.com/ardatan/graphql-mesh/commit/93fb3643d90c52084725d79b586ace8ecd570911)]:
  - @graphql-mesh/utils@0.103.8
  - @graphql-mesh/store@0.103.8
  - @omnigraph/json-schema@0.108.8
  - @graphql-mesh/types@0.103.8

## 0.108.7

### Patch Changes

- Updated dependencies
  [[`c2349ef`](https://github.com/ardatan/graphql-mesh/commit/c2349ef8029b2e555e9dc8afc1b0ee436ba4d85e),
  [`e82d900`](https://github.com/ardatan/graphql-mesh/commit/e82d900361e539eb39afed2a328339df92551419),
  [`1a7adbf`](https://github.com/ardatan/graphql-mesh/commit/1a7adbf28f126c0fc8ba834f8a7db886f7fba876)]:
  - @graphql-mesh/store@0.103.7
  - @omnigraph/json-schema@0.108.7
  - @graphql-mesh/types@0.103.7
  - @graphql-mesh/utils@0.103.7

## 0.108.6

### Patch Changes

- [#8092](https://github.com/ardatan/graphql-mesh/pull/8092)
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Added dependency
    [`@graphql-mesh/cross-helpers@^0.4.8` ↗︎](https://www.npmjs.com/package/@graphql-mesh/cross-helpers/v/0.4.8)
    (to `dependencies`)
  - Added dependency
    [`@graphql-mesh/store@^0.103.5` ↗︎](https://www.npmjs.com/package/@graphql-mesh/store/v/0.103.5)
    (to `dependencies`)
  - Added dependency
    [`@graphql-mesh/types@^0.103.5` ↗︎](https://www.npmjs.com/package/@graphql-mesh/types/v/0.103.5)
    (to `dependencies`)
  - Added dependency
    [`@graphql-mesh/utils@^0.103.5` ↗︎](https://www.npmjs.com/package/@graphql-mesh/utils/v/0.103.5)
    (to `dependencies`)
  - Added dependency [`tslib@^2.4.0` ↗︎](https://www.npmjs.com/package/tslib/v/2.4.0) (to
    `dependencies`)
  - Removed dependency
    [`@graphql-mesh/cross-helpers@^0.4.8` ↗︎](https://www.npmjs.com/package/@graphql-mesh/cross-helpers/v/0.4.8)
    (from `peerDependencies`)
  - Removed dependency
    [`@graphql-mesh/store@^0.103.5` ↗︎](https://www.npmjs.com/package/@graphql-mesh/store/v/0.103.5)
    (from `peerDependencies`)
  - Removed dependency
    [`@graphql-mesh/types@^0.103.5` ↗︎](https://www.npmjs.com/package/@graphql-mesh/types/v/0.103.5)
    (from `peerDependencies`)
  - Removed dependency
    [`@graphql-mesh/utils@^0.103.5` ↗︎](https://www.npmjs.com/package/@graphql-mesh/utils/v/0.103.5)
    (from `peerDependencies`)
  - Removed dependency [`tslib@^2.4.0` ↗︎](https://www.npmjs.com/package/tslib/v/2.4.0) (from
    `peerDependencies`)
- Updated dependencies
  [[`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9),
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9),
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9),
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9),
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9),
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9),
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9)]:
  - @graphql-mesh/cross-helpers@0.4.9
  - @graphql-mesh/store@0.103.6
  - @graphql-mesh/string-interpolation@0.5.7
  - @graphql-mesh/types@0.103.6
  - @graphql-mesh/utils@0.103.6
  - @omnigraph/json-schema@0.108.6
  - json-machete@0.97.5

## 0.108.5

### Patch Changes

- Updated dependencies
  [[`9f9f6fe`](https://github.com/ardatan/graphql-mesh/commit/9f9f6fe61c74eaa6572866eddd97c348307107a8),
  [`9f9f6fe`](https://github.com/ardatan/graphql-mesh/commit/9f9f6fe61c74eaa6572866eddd97c348307107a8)]:
  - @omnigraph/json-schema@0.108.5
  - @graphql-mesh/utils@0.103.5
  - @graphql-mesh/store@0.103.5
  - @graphql-mesh/types@0.103.5

## 0.108.4

### Patch Changes

- Updated dependencies
  [[`8fcfe3f`](https://github.com/ardatan/graphql-mesh/commit/8fcfe3f78a0be53e3b474231bfe7ee0594e54f91)]:
  - @graphql-mesh/types@0.103.4
  - @graphql-mesh/store@0.103.4
  - @graphql-mesh/utils@0.103.4
  - @omnigraph/json-schema@0.108.4

## 0.108.3

### Patch Changes

- Updated dependencies
  [[`6360755`](https://github.com/ardatan/graphql-mesh/commit/63607552017ed462c0555ad2e2ec6466c10d7ae4)]:
  - @graphql-mesh/utils@0.103.3
  - @graphql-mesh/store@0.103.3
  - @omnigraph/json-schema@0.108.3
  - @graphql-mesh/types@0.103.3

## 0.108.2

### Patch Changes

- Updated dependencies
  [[`bfd8929`](https://github.com/ardatan/graphql-mesh/commit/bfd89297b0fe4dbdd0fecff8c35c316e874b9a56)]:
  - @graphql-mesh/utils@0.103.2
  - @graphql-mesh/store@0.103.2
  - @omnigraph/json-schema@0.108.2
  - @graphql-mesh/types@0.103.2

## 0.108.1

### Patch Changes

- Updated dependencies
  [[`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac),
  [`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac),
  [`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac),
  [`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac),
  [`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac)]:
  - @graphql-mesh/cross-helpers@0.4.8
  - @graphql-mesh/store@0.103.1
  - @graphql-mesh/types@0.103.1
  - @graphql-mesh/utils@0.103.1
  - @omnigraph/json-schema@0.108.1

## 0.108.0

### Patch Changes

- Updated dependencies
  [[`0e49907`](https://github.com/ardatan/graphql-mesh/commit/0e49907cf19d91fe40c28237aa79bd55742b371f),
  [`9873b33`](https://github.com/ardatan/graphql-mesh/commit/9873b33f0cc6c3b3a3c3dc1a0a1cb18c827b8722)]:
  - @graphql-mesh/utils@0.103.0
  - @graphql-mesh/store@0.103.0
  - @omnigraph/json-schema@0.108.0
  - @graphql-mesh/types@0.103.0

## 0.107.8

### Patch Changes

- Updated dependencies
  [[`10dd636`](https://github.com/ardatan/graphql-mesh/commit/10dd6363c8a8dba762cd3a42c4c5069457a1976b)]:
  - @omnigraph/json-schema@0.107.8

## 0.107.7

### Patch Changes

- Updated dependencies
  [[`fcf18fb`](https://github.com/ardatan/graphql-mesh/commit/fcf18fb79cc5091c15d5d0fd37e7519dbd069c56)]:
  - @graphql-mesh/store@0.102.13
  - @graphql-mesh/types@0.102.13
  - @graphql-mesh/utils@0.102.13
  - @omnigraph/json-schema@0.107.7

## 0.107.6

### Patch Changes

- Updated dependencies
  [[`eee53b9`](https://github.com/ardatan/graphql-mesh/commit/eee53b9f455653166c39bca627b3261fbefe4eb7),
  [`eee53b9`](https://github.com/ardatan/graphql-mesh/commit/eee53b9f455653166c39bca627b3261fbefe4eb7)]:
  - @graphql-mesh/utils@0.102.12
  - @omnigraph/json-schema@0.107.6
  - @graphql-mesh/store@0.102.12
  - @graphql-mesh/types@0.102.12

## 0.107.5

### Patch Changes

- Updated dependencies
  [[`de41fc2`](https://github.com/ardatan/graphql-mesh/commit/de41fc2932433f8da35b9de9492720e6c8c100af),
  [`de41fc2`](https://github.com/ardatan/graphql-mesh/commit/de41fc2932433f8da35b9de9492720e6c8c100af),
  [`de41fc2`](https://github.com/ardatan/graphql-mesh/commit/de41fc2932433f8da35b9de9492720e6c8c100af)]:
  - @graphql-mesh/types@0.102.11
  - @graphql-mesh/utils@0.102.11
  - @omnigraph/json-schema@0.107.5
  - @graphql-mesh/store@0.102.11

## 0.107.4

### Patch Changes

- Updated dependencies
  [[`997b81c`](https://github.com/ardatan/graphql-mesh/commit/997b81c8a5d28508057806b4f16eecc5b713cf71),
  [`997b81c`](https://github.com/ardatan/graphql-mesh/commit/997b81c8a5d28508057806b4f16eecc5b713cf71),
  [`997b81c`](https://github.com/ardatan/graphql-mesh/commit/997b81c8a5d28508057806b4f16eecc5b713cf71)]:
  - @graphql-mesh/types@0.102.10
  - @graphql-mesh/utils@0.102.10
  - @omnigraph/json-schema@0.107.4
  - @graphql-mesh/store@0.102.10

## 0.107.3

### Patch Changes

- Updated dependencies
  [[`fad4d27`](https://github.com/ardatan/graphql-mesh/commit/fad4d27bfebb80a374c2041b86ffab509845effe)]:
  - @graphql-mesh/utils@0.102.9
  - @graphql-mesh/store@0.102.9
  - @omnigraph/json-schema@0.107.3
  - @graphql-mesh/types@0.102.9

## 0.107.2

### Patch Changes

- Updated dependencies
  [[`518c42c`](https://github.com/ardatan/graphql-mesh/commit/518c42c5a2bee00e224df95c2beb758a28d1323c),
  [`518c42c`](https://github.com/ardatan/graphql-mesh/commit/518c42c5a2bee00e224df95c2beb758a28d1323c),
  [`518c42c`](https://github.com/ardatan/graphql-mesh/commit/518c42c5a2bee00e224df95c2beb758a28d1323c)]:
  - @graphql-mesh/types@0.102.8
  - @graphql-mesh/utils@0.102.8
  - @omnigraph/json-schema@0.107.2
  - @graphql-mesh/store@0.102.8

## 0.107.1

### Patch Changes

- Updated dependencies
  [[`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be),
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be),
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be),
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be),
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be)]:
  - @graphql-mesh/cross-helpers@0.4.7
  - @graphql-mesh/store@0.102.7
  - @graphql-mesh/types@0.102.7
  - @graphql-mesh/utils@0.102.7
  - @omnigraph/json-schema@0.107.1

## 0.107.0

### Patch Changes

- Updated dependencies
  [[`c8b1309`](https://github.com/ardatan/graphql-mesh/commit/c8b1309a707c358dc446799a986c99e120767d0e)]:
  - @omnigraph/json-schema@0.107.0

## 0.106.8

### Patch Changes

- Updated dependencies
  [[`bf588d3`](https://github.com/ardatan/graphql-mesh/commit/bf588d372c0078378aaa24beea2da794af7949e6)]:
  - @graphql-mesh/utils@0.102.6
  - @graphql-mesh/store@0.102.6
  - @omnigraph/json-schema@0.106.8
  - @graphql-mesh/types@0.102.6

## 0.106.7

### Patch Changes

- Updated dependencies
  [[`e0c0a94`](https://github.com/ardatan/graphql-mesh/commit/e0c0a94c4d449f01c245a6bfa47e342b31479e3f),
  [`fd245f2`](https://github.com/ardatan/graphql-mesh/commit/fd245f2619346667038d3fcce9aa097994368815)]:
  - @omnigraph/json-schema@0.106.7

## 0.106.6

### Patch Changes

- Updated dependencies
  [[`3bf14b3`](https://github.com/ardatan/graphql-mesh/commit/3bf14b33ee621cce004a329928b8a04a68218016),
  [`b7f6ebf`](https://github.com/ardatan/graphql-mesh/commit/b7f6ebfa077957c3a1ecad1fed449e972cb09ae0),
  [`0a3e52c`](https://github.com/ardatan/graphql-mesh/commit/0a3e52c2ad2941e7c48f0e80706db41644797c2d)]:
  - @graphql-mesh/utils@0.102.5
  - @graphql-mesh/store@0.102.5
  - @omnigraph/json-schema@0.106.6
  - @graphql-mesh/types@0.102.5

## 0.106.5

### Patch Changes

- Updated dependencies []:
  - @omnigraph/json-schema@0.106.5

## 0.106.4

### Patch Changes

- Updated dependencies
  [[`edbc074`](https://github.com/ardatan/graphql-mesh/commit/edbc074523ebc86114bb3342f86b7bcd9268d005),
  [`edbc074`](https://github.com/ardatan/graphql-mesh/commit/edbc074523ebc86114bb3342f86b7bcd9268d005),
  [`edbc074`](https://github.com/ardatan/graphql-mesh/commit/edbc074523ebc86114bb3342f86b7bcd9268d005)]:
  - @graphql-mesh/types@0.102.4
  - @graphql-mesh/utils@0.102.4
  - @omnigraph/json-schema@0.106.4
  - @graphql-mesh/store@0.102.4

## 0.106.3

### Patch Changes

- Updated dependencies
  [[`14ec31f`](https://github.com/ardatan/graphql-mesh/commit/14ec31f95bc06e9a3d06fae387fc40cc534e01f4),
  [`14ec31f`](https://github.com/ardatan/graphql-mesh/commit/14ec31f95bc06e9a3d06fae387fc40cc534e01f4),
  [`14ec31f`](https://github.com/ardatan/graphql-mesh/commit/14ec31f95bc06e9a3d06fae387fc40cc534e01f4)]:
  - @graphql-mesh/types@0.102.3
  - @graphql-mesh/utils@0.102.3
  - @omnigraph/json-schema@0.106.3
  - @graphql-mesh/store@0.102.3

## 0.106.2

### Patch Changes

- Updated dependencies
  [[`5d95aad`](https://github.com/ardatan/graphql-mesh/commit/5d95aad185448e8e3a004a08e364f98ee9bbee2a)]:
  - @graphql-mesh/utils@0.102.2
  - @graphql-mesh/store@0.102.2
  - @omnigraph/json-schema@0.106.2
  - @graphql-mesh/types@0.102.2

## 0.106.1

### Patch Changes

- Updated dependencies
  [[`e49a7e6`](https://github.com/ardatan/graphql-mesh/commit/e49a7e69475b652a53a0f289a44247e8b7ea96de)]:
  - @graphql-mesh/utils@0.102.1
  - @graphql-mesh/store@0.102.1
  - @omnigraph/json-schema@0.106.1
  - @graphql-mesh/types@0.102.1

## 0.106.0

### Patch Changes

- Updated dependencies
  [[`13fa835`](https://github.com/ardatan/graphql-mesh/commit/13fa835036c3671305fc831fa236f110c33d9965),
  [`db41f96`](https://github.com/ardatan/graphql-mesh/commit/db41f96b392de95d5f3aff958df399bf58575373)]:
  - @graphql-mesh/string-interpolation@0.5.6
  - @graphql-mesh/types@0.102.0
  - @graphql-mesh/utils@0.102.0
  - @omnigraph/json-schema@0.106.0
  - @graphql-mesh/store@0.102.0

## 0.105.2

### Patch Changes

- [#7518](https://github.com/ardatan/graphql-mesh/pull/7518)
  [`b0cdc83`](https://github.com/ardatan/graphql-mesh/commit/b0cdc839699a1dd90d125289b49b75f703cbb18e)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - dependencies updates:
  - Updated dependency
    [`@omnigraph/json-schema@0.105.1` ↗︎](https://www.npmjs.com/package/@omnigraph/json-schema/v/0.105.1)
    (from `0.105.0`, in `dependencies`)
- Updated dependencies
  [[`b0cdc83`](https://github.com/ardatan/graphql-mesh/commit/b0cdc839699a1dd90d125289b49b75f703cbb18e)]:
  - @omnigraph/json-schema@0.105.2

## 0.105.1

### Patch Changes

- Updated dependencies []:
  - @omnigraph/json-schema@0.105.1

## 0.105.0

### Patch Changes

- Updated dependencies
  [[`d784488`](https://github.com/ardatan/graphql-mesh/commit/d784488dcf04b3b0bf32f386baf8b48e1f20d27e),
  [`190e9ec`](https://github.com/ardatan/graphql-mesh/commit/190e9ece9bc050a0564f3b5292ab5229e63d40a6),
  [`d784488`](https://github.com/ardatan/graphql-mesh/commit/d784488dcf04b3b0bf32f386baf8b48e1f20d27e),
  [`190e9ec`](https://github.com/ardatan/graphql-mesh/commit/190e9ece9bc050a0564f3b5292ab5229e63d40a6),
  [`d784488`](https://github.com/ardatan/graphql-mesh/commit/d784488dcf04b3b0bf32f386baf8b48e1f20d27e),
  [`190e9ec`](https://github.com/ardatan/graphql-mesh/commit/190e9ece9bc050a0564f3b5292ab5229e63d40a6),
  [`d784488`](https://github.com/ardatan/graphql-mesh/commit/d784488dcf04b3b0bf32f386baf8b48e1f20d27e),
  [`190e9ec`](https://github.com/ardatan/graphql-mesh/commit/190e9ece9bc050a0564f3b5292ab5229e63d40a6),
  [`d784488`](https://github.com/ardatan/graphql-mesh/commit/d784488dcf04b3b0bf32f386baf8b48e1f20d27e),
  [`190e9ec`](https://github.com/ardatan/graphql-mesh/commit/190e9ece9bc050a0564f3b5292ab5229e63d40a6),
  [`d784488`](https://github.com/ardatan/graphql-mesh/commit/d784488dcf04b3b0bf32f386baf8b48e1f20d27e)]:
  - @graphql-mesh/cross-helpers@0.4.6
  - @graphql-mesh/store@0.101.0
  - @graphql-mesh/types@0.101.0
  - @graphql-mesh/utils@0.101.0
  - @omnigraph/json-schema@0.105.0

## 0.104.0

### Patch Changes

- Updated dependencies
  [[`c06a048`](https://github.com/ardatan/graphql-mesh/commit/c06a0482e7431683f0b75fde3aebbb97aca00c4c),
  [`c06a048`](https://github.com/ardatan/graphql-mesh/commit/c06a0482e7431683f0b75fde3aebbb97aca00c4c),
  [`c06a048`](https://github.com/ardatan/graphql-mesh/commit/c06a0482e7431683f0b75fde3aebbb97aca00c4c),
  [`c06a048`](https://github.com/ardatan/graphql-mesh/commit/c06a0482e7431683f0b75fde3aebbb97aca00c4c),
  [`c06a048`](https://github.com/ardatan/graphql-mesh/commit/c06a0482e7431683f0b75fde3aebbb97aca00c4c),
  [`a324c5e`](https://github.com/ardatan/graphql-mesh/commit/a324c5ef300c25dcfa265f3457453b50af0b83e7),
  [`48868b0`](https://github.com/ardatan/graphql-mesh/commit/48868b0e3ff5e30ba589f250d490f285c0365433),
  [`4d1eb28`](https://github.com/ardatan/graphql-mesh/commit/4d1eb285c2b703c5f80473ad0f316004306fac7f),
  [`a324c5e`](https://github.com/ardatan/graphql-mesh/commit/a324c5ef300c25dcfa265f3457453b50af0b83e7)]:
  - @graphql-mesh/cross-helpers@0.4.5
  - @graphql-mesh/store@0.100.0
  - @graphql-mesh/types@0.100.0
  - @graphql-mesh/utils@0.100.0
  - @omnigraph/json-schema@0.104.0
  - json-machete@0.97.4

## 0.103.2

### Patch Changes

- Updated dependencies
  [[`a1bfc49`](https://github.com/ardatan/graphql-mesh/commit/a1bfc492ac3378f22b79a51824407e776b496a84)]:
  - @graphql-mesh/types@0.99.7
  - @graphql-mesh/store@0.99.7
  - @graphql-mesh/utils@0.99.7
  - @omnigraph/json-schema@0.103.2

## 0.103.1

### Patch Changes

- Updated dependencies
  [[`6c67e77`](https://github.com/ardatan/graphql-mesh/commit/6c67e77d3c308615a733577293ecb6dd55793aeb),
  [`6c67e77`](https://github.com/ardatan/graphql-mesh/commit/6c67e77d3c308615a733577293ecb6dd55793aeb),
  [`6c67e77`](https://github.com/ardatan/graphql-mesh/commit/6c67e77d3c308615a733577293ecb6dd55793aeb),
  [`6c67e77`](https://github.com/ardatan/graphql-mesh/commit/6c67e77d3c308615a733577293ecb6dd55793aeb)]:
  - @graphql-mesh/types@0.99.6
  - @graphql-mesh/utils@0.99.6
  - @omnigraph/json-schema@0.103.1
  - @graphql-mesh/store@0.99.6

## 0.103.0

### Patch Changes

- Updated dependencies
  [[`a4e53d9`](https://github.com/ardatan/graphql-mesh/commit/a4e53d9407b8dcb4b57fb233b8dddfee770d06f5),
  [`8bccd9a`](https://github.com/ardatan/graphql-mesh/commit/8bccd9a2475c49444a8751a1cdc25386fbacc2b7)]:
  - @omnigraph/json-schema@0.103.0

## 0.102.7

### Patch Changes

- Updated dependencies
  [[`33c23e8`](https://github.com/ardatan/graphql-mesh/commit/33c23e83a60328df806a8adc8d262a0c6de7e5a4)]:
  - @graphql-mesh/utils@0.99.5
  - @graphql-mesh/store@0.99.5
  - @omnigraph/json-schema@0.102.7
  - @graphql-mesh/types@0.99.5

## 0.102.6

### Patch Changes

- Updated dependencies
  [[`c4190a9`](https://github.com/ardatan/graphql-mesh/commit/c4190a9ca20a77356ba0ff165cb47da28c43ff2f)]:
  - @omnigraph/json-schema@0.102.6

## 0.102.5

### Patch Changes

- Updated dependencies
  [[`597e790`](https://github.com/ardatan/graphql-mesh/commit/597e7905e542be06e7f576d8ffde3f94d7b0630b),
  [`597e790`](https://github.com/ardatan/graphql-mesh/commit/597e7905e542be06e7f576d8ffde3f94d7b0630b)]:
  - @graphql-mesh/utils@0.99.4
  - @graphql-mesh/store@0.99.4
  - @omnigraph/json-schema@0.102.5
  - @graphql-mesh/types@0.99.4

## 0.102.4

### Patch Changes

- Updated dependencies
  [[`5e5dec5`](https://github.com/ardatan/graphql-mesh/commit/5e5dec51b571df8d23a4379f61fd7fbd7a3df58e),
  [`5e5dec5`](https://github.com/ardatan/graphql-mesh/commit/5e5dec51b571df8d23a4379f61fd7fbd7a3df58e)]:
  - @graphql-mesh/utils@0.99.3
  - @graphql-mesh/store@0.99.3
  - @omnigraph/json-schema@0.102.4
  - @graphql-mesh/types@0.99.3

## 0.102.3

### Patch Changes

- Updated dependencies
  [[`ffe0346`](https://github.com/ardatan/graphql-mesh/commit/ffe0346c3378523cb5fcd00d58ae4ca688438d23)]:
  - @omnigraph/json-schema@0.102.3

## 0.102.2

### Patch Changes

- Updated dependencies
  [[`b01f3ea`](https://github.com/ardatan/graphql-mesh/commit/b01f3eabdc42d8905e8d586a4845e8394c094033),
  [`0bdc18d`](https://github.com/ardatan/graphql-mesh/commit/0bdc18df3d150a61abf987b8829934ed4ca02eed),
  [`4bc495c`](https://github.com/ardatan/graphql-mesh/commit/4bc495c03493f18c85e11f3f5fb54b3c35d16d8e),
  [`4bc495c`](https://github.com/ardatan/graphql-mesh/commit/4bc495c03493f18c85e11f3f5fb54b3c35d16d8e),
  [`4bc495c`](https://github.com/ardatan/graphql-mesh/commit/4bc495c03493f18c85e11f3f5fb54b3c35d16d8e)]:
  - @graphql-mesh/string-interpolation@0.5.5
  - @graphql-mesh/types@0.99.2
  - @graphql-mesh/utils@0.99.2
  - @omnigraph/json-schema@0.102.2
  - @graphql-mesh/store@0.99.2

## 0.102.1

### Patch Changes

- Updated dependencies
  [[`7800514`](https://github.com/ardatan/graphql-mesh/commit/780051468203f3e82e7fee4ac40ce8b8a2cb10a3),
  [`7800514`](https://github.com/ardatan/graphql-mesh/commit/780051468203f3e82e7fee4ac40ce8b8a2cb10a3),
  [`22e4dd0`](https://github.com/ardatan/graphql-mesh/commit/22e4dd038b73d38b4cf9eaa407c4e652bec77455),
  [`7800514`](https://github.com/ardatan/graphql-mesh/commit/780051468203f3e82e7fee4ac40ce8b8a2cb10a3)]:
  - @graphql-mesh/types@0.99.1
  - @graphql-mesh/utils@0.99.1
  - @omnigraph/json-schema@0.102.1
  - @graphql-mesh/store@0.99.1

## 0.102.0

### Patch Changes

- Updated dependencies
  [[`a8e3f00`](https://github.com/ardatan/graphql-mesh/commit/a8e3f003264f2a4703a35a08667818fa8800dc00),
  [`27e3cc9`](https://github.com/ardatan/graphql-mesh/commit/27e3cc97c1218863cf2948902bdca050bd71d18a),
  [`ededa2c`](https://github.com/ardatan/graphql-mesh/commit/ededa2c9e0fd44b338f2d3c66adfa1b59b130fa2),
  [`3aa1583`](https://github.com/ardatan/graphql-mesh/commit/3aa1583db989ef79a706873e9e5786d1cf61de89),
  [`a8e3f00`](https://github.com/ardatan/graphql-mesh/commit/a8e3f003264f2a4703a35a08667818fa8800dc00),
  [`bdefa6f`](https://github.com/ardatan/graphql-mesh/commit/bdefa6ff98a1b67ee7458e9ed233f261f523baae)]:
  - @graphql-mesh/utils@0.99.0
  - @omnigraph/json-schema@0.102.0
  - @graphql-mesh/store@0.99.0
  - @graphql-mesh/types@0.99.0

## 0.101.2

### Patch Changes

- Updated dependencies
  [[`a387451`](https://github.com/ardatan/graphql-mesh/commit/a38745126d8f7f58247afad9d4c16213c6dc4a65)]:
  - @omnigraph/json-schema@0.101.2

## 0.101.1

### Patch Changes

- Updated dependencies
  [[`0d916a4`](https://github.com/ardatan/graphql-mesh/commit/0d916a4b4603ca57a383337f42c51ef8d5f4ae3d),
  [`0d916a4`](https://github.com/ardatan/graphql-mesh/commit/0d916a4b4603ca57a383337f42c51ef8d5f4ae3d),
  [`0d916a4`](https://github.com/ardatan/graphql-mesh/commit/0d916a4b4603ca57a383337f42c51ef8d5f4ae3d),
  [`0d916a4`](https://github.com/ardatan/graphql-mesh/commit/0d916a4b4603ca57a383337f42c51ef8d5f4ae3d),
  [`0d916a4`](https://github.com/ardatan/graphql-mesh/commit/0d916a4b4603ca57a383337f42c51ef8d5f4ae3d),
  [`8a04cf7`](https://github.com/ardatan/graphql-mesh/commit/8a04cf7abff41122d5268c57acfb26e97712730b)]:
  - @graphql-mesh/cross-helpers@0.4.4
  - @graphql-mesh/store@0.98.10
  - @graphql-mesh/types@0.98.10
  - @graphql-mesh/utils@0.98.10
  - @omnigraph/json-schema@0.101.1

## 0.101.0

### Minor Changes

- [#7145](https://github.com/ardatan/graphql-mesh/pull/7145)
  [`7544594`](https://github.com/ardatan/graphql-mesh/commit/75445949f91f225ffed15491b8040b61ec4cf3ae)
  Thanks [@ardatan](https://github.com/ardatan)! - POTENTIAL BREAKING CHANGE:

  Now `@httpOperation` and `@transport` directive serializes headers as `[string, string][]` instead
  of stringified JSON.

  ```diff
  @httpOperation(
  -  operationSpecificHeaders: [["Authorization", "Bearer 123"], ["X-Api-Key", "123"]]
  +  operationSpecificHeaders: "{\"Authorization\": \"Bearer 123\", \"X-Api-Key\": \"123\"}"
  )
  ```

  ```diff
  @transport(
  -  headers: [["Authorization, "Bearer 123"], ["X-Api-Key", "123"]]
  +  headers: "{\"Authorization, \"Bearer 123\", \"X-Api-Key\": \"123\"}"
  )
  ```

  Also incorrect placement of `@transport` has been fixed to `SCHEMA`

  ```diff
  directive @transport on
  -  FIELD_DEFINITION
  +  SCHEMA
  ```

  There is still backwards compatibility but this might look like a breaking change for some users
  during schema validation.

### Patch Changes

- [#7046](https://github.com/ardatan/graphql-mesh/pull/7046)
  [`ac77ce9`](https://github.com/ardatan/graphql-mesh/commit/ac77ce94f1e9a78e2dace14128ea1d6843732d19)
  Thanks [@ardatan](https://github.com/ardatan)! - New option for query string parameters
  `jsonStringify`;

  Now either under the operation or globally, you can set `jsonStringify` to `true` to stringify
  nested query string parameters as JSON.

  ```yaml
  operations:
    - type: Query
      field: books
      method: GET
      path: /books
      queryStringOptions:
        jsonStringify: true
      queryParamArgMap:
        page: page
      argTypeMap:
        page:
          type: object
          additionalProperties: false
          properties:
            limit:
              type: integer
            offset:
              type: integer
      responseSample:
        books:
          - title: 'Book 1'
          - title: 'Book 2'
  ```

  Then the URL will be `/books?page={"limit":10,"offset":0}`, as you can see `page` is stringified
  as JSON.

- Updated dependencies
  [[`7544594`](https://github.com/ardatan/graphql-mesh/commit/75445949f91f225ffed15491b8040b61ec4cf3ae),
  [`f985978`](https://github.com/ardatan/graphql-mesh/commit/f9859784ad854207e4d32bda11c904b5301610ee),
  [`7544594`](https://github.com/ardatan/graphql-mesh/commit/75445949f91f225ffed15491b8040b61ec4cf3ae),
  [`7544594`](https://github.com/ardatan/graphql-mesh/commit/75445949f91f225ffed15491b8040b61ec4cf3ae),
  [`ac77ce9`](https://github.com/ardatan/graphql-mesh/commit/ac77ce94f1e9a78e2dace14128ea1d6843732d19)]:
  - @omnigraph/json-schema@0.101.0
  - @graphql-mesh/utils@0.98.9
  - @graphql-mesh/store@0.98.9
  - @graphql-mesh/types@0.98.9

## 0.100.13

### Patch Changes

- Updated dependencies []:
  - @omnigraph/json-schema@0.100.13

## 0.100.12

### Patch Changes

- Updated dependencies
  [[`88d6232`](https://github.com/ardatan/graphql-mesh/commit/88d623289e187435ddc88bbe3f4623a727101207),
  [`b5bf97c`](https://github.com/ardatan/graphql-mesh/commit/b5bf97c6fd92dbfa9ed88e03003910a1247149a0),
  [`4c75671`](https://github.com/ardatan/graphql-mesh/commit/4c756717247eb0a8f3431e31e6c86fc97297bd32),
  [`88d6232`](https://github.com/ardatan/graphql-mesh/commit/88d623289e187435ddc88bbe3f4623a727101207),
  [`88d6232`](https://github.com/ardatan/graphql-mesh/commit/88d623289e187435ddc88bbe3f4623a727101207)]:
  - @graphql-mesh/utils@0.98.8
  - @graphql-mesh/types@0.98.8
  - @graphql-mesh/store@0.98.8
  - @omnigraph/json-schema@0.100.12

## 0.100.11

### Patch Changes

- Updated dependencies
  [[`19e90eb`](https://github.com/ardatan/graphql-mesh/commit/19e90ebc82b6636b9e89118efe672b67459514c1),
  [`40d9235`](https://github.com/ardatan/graphql-mesh/commit/40d9235fc9b90b5d3b75adc8228b40bc6e476078)]:
  - @graphql-mesh/store@0.98.7
  - @omnigraph/json-schema@0.100.11
  - @graphql-mesh/types@0.98.7
  - @graphql-mesh/utils@0.98.7

## 0.100.10

### Patch Changes

- Updated dependencies
  [[`882091b`](https://github.com/ardatan/graphql-mesh/commit/882091b1cb0b76c110b258c7a52a54eec4ad7815)]:
  - @omnigraph/json-schema@0.100.10

## 0.100.9

### Patch Changes

- Updated dependencies
  [[`270679b`](https://github.com/ardatan/graphql-mesh/commit/270679bb81046727ffe417800cbaa9924fb1bf5c),
  [`e569774`](https://github.com/ardatan/graphql-mesh/commit/e569774dd6491dd64093323b751f4926cf428932),
  [`270679b`](https://github.com/ardatan/graphql-mesh/commit/270679bb81046727ffe417800cbaa9924fb1bf5c),
  [`270679b`](https://github.com/ardatan/graphql-mesh/commit/270679bb81046727ffe417800cbaa9924fb1bf5c),
  [`270679b`](https://github.com/ardatan/graphql-mesh/commit/270679bb81046727ffe417800cbaa9924fb1bf5c),
  [`3288e30`](https://github.com/ardatan/graphql-mesh/commit/3288e302d3a8ed82a6138e33fa5c47aa95493aec),
  [`270679b`](https://github.com/ardatan/graphql-mesh/commit/270679bb81046727ffe417800cbaa9924fb1bf5c)]:
  - @graphql-mesh/cross-helpers@0.4.3
  - @graphql-mesh/store@0.98.6
  - @graphql-mesh/types@0.98.6
  - @graphql-mesh/utils@0.98.6
  - @omnigraph/json-schema@0.100.9

## 0.100.8

### Patch Changes

- Updated dependencies
  [[`c4d2249`](https://github.com/ardatan/graphql-mesh/commit/c4d22497b4249f9a0969e1d01efbe0721774ce73)]:
  - @graphql-mesh/utils@0.98.5
  - @graphql-mesh/store@0.98.5
  - @omnigraph/json-schema@0.100.8
  - @graphql-mesh/types@0.98.5

## 0.100.7

### Patch Changes

- [#6966](https://github.com/ardatan/graphql-mesh/pull/6966)
  [`5bfef52`](https://github.com/ardatan/graphql-mesh/commit/5bfef5249fd8c02dd7063ee84c0edb52a476f58f)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`graphql-compose@9.0.11` ↗︎](https://www.npmjs.com/package/graphql-compose/v/9.0.11) (from
    `9.0.10`, in `dependencies`)
- Updated dependencies
  [[`5bfef52`](https://github.com/ardatan/graphql-mesh/commit/5bfef5249fd8c02dd7063ee84c0edb52a476f58f)]:
  - @omnigraph/json-schema@0.100.7

## 0.100.6

### Patch Changes

- Updated dependencies
  [[`fb59244`](https://github.com/ardatan/graphql-mesh/commit/fb592447c12950582881b24c0ca035a34d2ca48c)]:
  - @omnigraph/json-schema@0.100.6
  - @graphql-mesh/types@0.98.4
  - @graphql-mesh/utils@0.98.4
  - @graphql-mesh/store@0.98.4

## 0.100.5

### Patch Changes

- [#6942](https://github.com/ardatan/graphql-mesh/pull/6942)
  [`234d2f9`](https://github.com/ardatan/graphql-mesh/commit/234d2f9d390bd340b0f7bcdb8f335334ff5f60b9)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@json-schema-tools/meta-schema@1.7.5` ↗︎](https://www.npmjs.com/package/@json-schema-tools/meta-schema/v/1.7.5)
    (from `1.7.4`, in `dependencies`)

- Updated dependencies
  [[`234d2f9`](https://github.com/ardatan/graphql-mesh/commit/234d2f9d390bd340b0f7bcdb8f335334ff5f60b9),
  [`234d2f9`](https://github.com/ardatan/graphql-mesh/commit/234d2f9d390bd340b0f7bcdb8f335334ff5f60b9)]:
  - @omnigraph/json-schema@0.100.5
  - json-machete@0.97.3

## 0.100.4

### Patch Changes

- Updated dependencies
  [[`c47b2aa`](https://github.com/ardatan/graphql-mesh/commit/c47b2aa8c225f04157c1391c638f866bb01edffa)]:
  - @omnigraph/json-schema@0.100.4
  - @graphql-mesh/types@0.98.3
  - @graphql-mesh/utils@0.98.3
  - @graphql-mesh/store@0.98.3

## 0.100.3

### Patch Changes

- Updated dependencies
  [[`f6af4b0`](https://github.com/ardatan/graphql-mesh/commit/f6af4b07807f135d131348839230e2923737af79)]:
  - @omnigraph/json-schema@0.100.3

## 0.100.2

### Patch Changes

- Updated dependencies
  [[`96dd11d`](https://github.com/ardatan/graphql-mesh/commit/96dd11d3c5b70a4971e56d47c8b200d4dc980f38)]:
  - @omnigraph/json-schema@0.100.2
  - @graphql-mesh/cross-helpers@0.4.2
  - @graphql-mesh/store@0.98.2
  - @graphql-mesh/types@0.98.2
  - @graphql-mesh/utils@0.98.2

## 0.100.1

### Patch Changes

- Updated dependencies
  [[`3d88cb8`](https://github.com/ardatan/graphql-mesh/commit/3d88cb8ff1829081411fcb2051ad18d7f89536ba),
  [`6044b7f`](https://github.com/ardatan/graphql-mesh/commit/6044b7f8bd72ee3d4460d9f09f303ea6fc4e007b)]:
  - @graphql-mesh/string-interpolation@0.5.4
  - @graphql-mesh/types@0.98.1
  - @graphql-mesh/utils@0.98.1
  - @omnigraph/json-schema@0.100.1
  - @graphql-mesh/store@0.98.1

## 0.100.0

### Patch Changes

- [#6832](https://github.com/ardatan/graphql-mesh/pull/6832)
  [`6521fa0`](https://github.com/ardatan/graphql-mesh/commit/6521fa0ec66fd5af734d8ca03941d78d852d3a0c)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@json-schema-tools/meta-schema@1.7.4` ↗︎](https://www.npmjs.com/package/@json-schema-tools/meta-schema/v/1.7.4)
    (from `1.7.0`, in `dependencies`)
- Updated dependencies
  [[`2fcadce`](https://github.com/ardatan/graphql-mesh/commit/2fcadce67b9acbcab2a14aa9ea57dbb84101f0b5),
  [`2fcadce`](https://github.com/ardatan/graphql-mesh/commit/2fcadce67b9acbcab2a14aa9ea57dbb84101f0b5),
  [`6521fa0`](https://github.com/ardatan/graphql-mesh/commit/6521fa0ec66fd5af734d8ca03941d78d852d3a0c),
  [`d793807`](https://github.com/ardatan/graphql-mesh/commit/d793807f43ece9bf797f1b9fc9252ab959753492),
  [`2fcadce`](https://github.com/ardatan/graphql-mesh/commit/2fcadce67b9acbcab2a14aa9ea57dbb84101f0b5),
  [`6399add`](https://github.com/ardatan/graphql-mesh/commit/6399addeeca2d5cf0bf545c537d01c784de65e84),
  [`6521fa0`](https://github.com/ardatan/graphql-mesh/commit/6521fa0ec66fd5af734d8ca03941d78d852d3a0c),
  [`6399add`](https://github.com/ardatan/graphql-mesh/commit/6399addeeca2d5cf0bf545c537d01c784de65e84)]:
  - @graphql-mesh/types@0.98.0
  - @graphql-mesh/utils@0.98.0
  - @omnigraph/json-schema@0.100.0
  - json-machete@0.97.2
  - @graphql-mesh/store@0.98.0

## 0.99.6

### Patch Changes

- Updated dependencies
  [[`52f74e7`](https://github.com/ardatan/graphql-mesh/commit/52f74e75219a32d30dea693a571c64c9c7519eb6)]:
  - @graphql-mesh/types@0.97.5
  - @graphql-mesh/store@0.97.5
  - @graphql-mesh/utils@0.97.5
  - @omnigraph/json-schema@0.99.6

## 0.99.5

### Patch Changes

- Updated dependencies
  [[`e2fb7ed`](https://github.com/ardatan/graphql-mesh/commit/e2fb7edb8b02a53fa6f1b1f1fba629ea7c84488f),
  [`e2fb7ed`](https://github.com/ardatan/graphql-mesh/commit/e2fb7edb8b02a53fa6f1b1f1fba629ea7c84488f),
  [`ff33394`](https://github.com/ardatan/graphql-mesh/commit/ff3339451d8911f9b9265e158ad86844648ee12f)]:
  - @graphql-mesh/utils@0.97.4
  - @graphql-mesh/types@0.97.4
  - @graphql-mesh/store@0.97.4
  - @omnigraph/json-schema@0.99.5

## 0.99.4

### Patch Changes

- Updated dependencies
  [[`57f4a60`](https://github.com/ardatan/graphql-mesh/commit/57f4a601c1f9819937c784ab9aae68f3368cbefd)]:
  - @graphql-mesh/types@0.97.3
  - @graphql-mesh/store@0.97.3
  - @graphql-mesh/utils@0.97.3
  - @omnigraph/json-schema@0.99.4

## 0.99.3

### Patch Changes

- Updated dependencies
  [[`7a712ab`](https://github.com/ardatan/graphql-mesh/commit/7a712ab915ac3216765951080e689d510b5682a6)]:
  - @graphql-mesh/types@0.97.2
  - @graphql-mesh/store@0.97.2
  - @graphql-mesh/utils@0.97.2
  - @omnigraph/json-schema@0.99.3

## 0.99.2

### Patch Changes

- Updated dependencies
  [[`9667954`](https://github.com/ardatan/graphql-mesh/commit/96679547598ccdaf765335b13b937248df662d77)]:
  - @omnigraph/json-schema@0.99.2

## 0.99.1

### Patch Changes

- Updated dependencies
  [[`dbaf72c`](https://github.com/ardatan/graphql-mesh/commit/dbaf72c4520f64524dce14b798019639c4d57020)]:
  - @graphql-mesh/types@0.97.1
  - @graphql-mesh/store@0.97.1
  - @graphql-mesh/utils@0.97.1
  - @omnigraph/json-schema@0.99.1

## 0.99.0

### Patch Changes

- Updated dependencies
  [[`92dce67`](https://github.com/ardatan/graphql-mesh/commit/92dce67df35d70001ca9c818870a85256175279a),
  [`70b05a2`](https://github.com/ardatan/graphql-mesh/commit/70b05a20a948b5ebed5306c14710c8839225cdad)]:
  - @graphql-mesh/types@0.97.0
  - @graphql-mesh/utils@0.97.0
  - @graphql-mesh/store@0.97.0
  - @omnigraph/json-schema@0.99.0

## 0.98.2

### Patch Changes

- Updated dependencies
  [[`0f274ef`](https://github.com/ardatan/graphql-mesh/commit/0f274ef8177068da65e50e08607998d0ed63e8b9)]:
  - @graphql-mesh/utils@0.96.6
  - @graphql-mesh/store@0.96.6
  - @omnigraph/json-schema@0.98.2
  - @graphql-mesh/types@0.96.6

## 0.98.1

### Patch Changes

- Updated dependencies
  [[`2138dea`](https://github.com/ardatan/graphql-mesh/commit/2138dea53c28fafe92fa1dc4243e3329d401d064),
  [`4b3ea1d`](https://github.com/ardatan/graphql-mesh/commit/4b3ea1d4ac804341d8dcae289ec1eac37026b908)]:
  - @omnigraph/json-schema@0.98.1
  - @graphql-mesh/types@0.96.5
  - @graphql-mesh/store@0.96.5
  - @graphql-mesh/utils@0.96.5

## 0.98.0

### Patch Changes

- Updated dependencies
  [[`a7984e5`](https://github.com/ardatan/graphql-mesh/commit/a7984e5ab214ddd7f75dca0f03b2e7e8ad768211),
  [`ae7b085`](https://github.com/ardatan/graphql-mesh/commit/ae7b085e93ba911f03bbfd2a15ff9ca8be9f4de8),
  [`a7984e5`](https://github.com/ardatan/graphql-mesh/commit/a7984e5ab214ddd7f75dca0f03b2e7e8ad768211)]:
  - @omnigraph/json-schema@0.98.0
  - @graphql-mesh/types@0.96.4
  - @graphql-mesh/store@0.96.4
  - @graphql-mesh/utils@0.96.4

## 0.97.4

### Patch Changes

- Updated dependencies
  [[`ac26793`](https://github.com/ardatan/graphql-mesh/commit/ac26793e59f76f0839b61a8030e0eefc7383e640)]:
  - @graphql-mesh/types@0.96.3
  - @omnigraph/json-schema@0.97.4
  - @graphql-mesh/store@0.96.3
  - @graphql-mesh/utils@0.96.3

## 0.97.3

### Patch Changes

- Updated dependencies
  [[`87501f4`](https://github.com/ardatan/graphql-mesh/commit/87501f45127bdc98440e78c591390e3f735ada00)]:
  - @omnigraph/json-schema@0.97.3

## 0.97.2

### Patch Changes

- Updated dependencies
  [[`d758afa`](https://github.com/ardatan/graphql-mesh/commit/d758afa7da55cf3ed6b4ed9e8cccfd0ed67fe658),
  [`4fac014`](https://github.com/ardatan/graphql-mesh/commit/4fac01400544bc6e8b2a4ae55f1a4dd4771bbc5c)]:
  - @graphql-mesh/types@0.96.2
  - @graphql-mesh/store@0.96.2
  - @omnigraph/json-schema@0.97.2
  - @graphql-mesh/utils@0.96.2

## 0.97.1

### Patch Changes

- Updated dependencies
  [[`0825974`](https://github.com/ardatan/graphql-mesh/commit/08259742cf6ef1243e1d4124e90d91af0c05d383),
  [`427ff87`](https://github.com/ardatan/graphql-mesh/commit/427ff871cd13781a4cd3dd0ead54cad3d100d083),
  [`c51549d`](https://github.com/ardatan/graphql-mesh/commit/c51549d8d93d94b5bbb09ba60f29b37d10c7cc39),
  [`e6c7fde`](https://github.com/ardatan/graphql-mesh/commit/e6c7fde5b4aec4427beee91b9e9c444d99a9ece1),
  [`a665baf`](https://github.com/ardatan/graphql-mesh/commit/a665baf90376cbdb552c7cabbb5e90e856c24fd1)]:
  - @graphql-mesh/store@0.96.1
  - @omnigraph/json-schema@0.97.1
  - json-machete@0.97.1
  - @graphql-mesh/types@0.96.1
  - @graphql-mesh/utils@0.96.1

## 0.97.0

### Patch Changes

- [`df7d9df10`](https://github.com/ardatan/graphql-mesh/commit/df7d9df10842738cb24ca02743cbb2dd624636e8)
  Thanks [@ardatan](https://github.com/ardatan)! - Add note for deprecation of bundles

- Updated dependencies
  [[`7909bcb8c`](https://github.com/ardatan/graphql-mesh/commit/7909bcb8cbae5d1449f242b1da86e143760ab517),
  [`47a50aa6d`](https://github.com/ardatan/graphql-mesh/commit/47a50aa6d1a1bb9766f0895b206756741c0f6769)]:
  - @omnigraph/json-schema@0.97.0
  - json-machete@0.97.0

## 0.96.0

### Minor Changes

- [#6222](https://github.com/ardatan/graphql-mesh/pull/6222)
  [`5c6a8f784`](https://github.com/ardatan/graphql-mesh/commit/5c6a8f784a787641b90349e584b49de629cc41ff)
  Thanks [@ardatan](https://github.com/ardatan)! - BREAKING: Drop bundles, you can use the SDL
  output from the artifacts later as a `source` of the handler

### Patch Changes

- Updated dependencies
  [[`5c6a8f784`](https://github.com/ardatan/graphql-mesh/commit/5c6a8f784a787641b90349e584b49de629cc41ff)]:
  - @omnigraph/json-schema@0.96.0
  - @graphql-mesh/types@0.96.0
  - json-machete@0.96.0
  - @graphql-mesh/store@0.96.0
  - @graphql-mesh/utils@0.96.0

## 0.95.12

### Patch Changes

- Updated dependencies
  [[`9b8ba5d47`](https://github.com/ardatan/graphql-mesh/commit/9b8ba5d472b82af9adddee000e0b32af9c97058e),
  [`b4d38c55d`](https://github.com/ardatan/graphql-mesh/commit/b4d38c55df8c4d2aeb98325555979eb09d065906)]:
  - @omnigraph/json-schema@0.95.12
  - @graphql-mesh/string-interpolation@0.5.3
  - @graphql-mesh/utils@0.95.8
  - json-machete@0.95.8
  - @graphql-mesh/store@0.95.8
  - @graphql-mesh/types@0.95.8

## 0.95.11

### Patch Changes

- Updated dependencies
  [[`7f467f522`](https://github.com/Urigo/graphql-mesh/commit/7f467f5227c3bb840a2483f6e8f8a2fed9d907e4)]:
  - @omnigraph/json-schema@0.95.11

## 0.95.10

### Patch Changes

- Updated dependencies
  [[`f55e946fc`](https://github.com/Urigo/graphql-mesh/commit/f55e946fc6472ea7b9bb8d85171b94ce79500cfb)]:
  - @omnigraph/json-schema@0.95.10

## 0.95.9

### Patch Changes

- Updated dependencies
  [[`ae5e7c972`](https://github.com/Urigo/graphql-mesh/commit/ae5e7c9728e572ea75c0f4e3b57dad932658155c)]:
  - @omnigraph/json-schema@0.95.9

## 0.95.8

### Patch Changes

- [`a13969c77`](https://github.com/Urigo/graphql-mesh/commit/a13969c77794c44493d7a9426be7e38a6d673c88)
  Thanks [@ardatan](https://github.com/ardatan)! - Support \`deprecated\` in OpenAPI and JSON
  Schemas

- Updated dependencies
  [[`a13969c77`](https://github.com/Urigo/graphql-mesh/commit/a13969c77794c44493d7a9426be7e38a6d673c88)]:
  - @omnigraph/json-schema@0.95.8
  - @graphql-mesh/types@0.95.7
  - json-machete@0.95.7
  - @graphql-mesh/store@0.95.7
  - @graphql-mesh/utils@0.95.7

## 0.95.7

### Patch Changes

- Updated dependencies
  [[`8e1056cf9`](https://github.com/Urigo/graphql-mesh/commit/8e1056cf91b0e7069499f5102aaed163a0168597)]:
  - @graphql-mesh/string-interpolation@0.5.2
  - @omnigraph/json-schema@0.95.7
  - @graphql-mesh/utils@0.95.6
  - json-machete@0.95.6
  - @graphql-mesh/store@0.95.6
  - @graphql-mesh/types@0.95.6

## 0.95.6

### Patch Changes

- Updated dependencies
  [[`b8f16a42b`](https://github.com/Urigo/graphql-mesh/commit/b8f16a42bf599723c2e311c47e74f812c6d1b781),
  [`b8f16a42b`](https://github.com/Urigo/graphql-mesh/commit/b8f16a42bf599723c2e311c47e74f812c6d1b781)]:
  - @graphql-mesh/cross-helpers@0.4.1
  - @graphql-mesh/types@0.95.5
  - json-machete@0.95.5
  - @omnigraph/json-schema@0.95.6
  - @graphql-mesh/store@0.95.5
  - @graphql-mesh/utils@0.95.5

## 0.95.5

### Patch Changes

- Updated dependencies
  [[`625e5d787`](https://github.com/Urigo/graphql-mesh/commit/625e5d7878d44abd7c9d1542bf5cdcd4e37e2411)]:
  - @graphql-mesh/types@0.95.4
  - json-machete@0.95.4
  - @omnigraph/json-schema@0.95.5
  - @graphql-mesh/store@0.95.4
  - @graphql-mesh/utils@0.95.4

## 0.95.4

### Patch Changes

- Updated dependencies
  [[`33ae7a89a`](https://github.com/Urigo/graphql-mesh/commit/33ae7a89a13f40ebbe0a01620e378fe4a914df7f)]:
  - @graphql-mesh/types@0.95.3
  - @graphql-mesh/utils@0.95.3
  - json-machete@0.95.3
  - @omnigraph/json-schema@0.95.4
  - @graphql-mesh/store@0.95.3

## 0.95.3

### Patch Changes

- Updated dependencies
  [[`94afd25a0`](https://github.com/Urigo/graphql-mesh/commit/94afd25a05581715fb9a0f360859fddba9698fca)]:
  - @omnigraph/json-schema@0.95.3

## 0.95.2

### Patch Changes

- Updated dependencies
  [[`d8da4b282`](https://github.com/Urigo/graphql-mesh/commit/d8da4b282ab15ab6d0ea24c78c172e31fa1170ea)]:
  - @graphql-mesh/types@0.95.2
  - json-machete@0.95.2
  - @omnigraph/json-schema@0.95.2
  - @graphql-mesh/store@0.95.2
  - @graphql-mesh/utils@0.95.2

## 0.95.1

### Patch Changes

- Updated dependencies
  [[`7cdc69e04`](https://github.com/Urigo/graphql-mesh/commit/7cdc69e0454ab99ea5c3b8072ac28da8f81a8796)]:
  - @graphql-mesh/types@0.95.1
  - json-machete@0.95.1
  - @omnigraph/json-schema@0.95.1
  - @graphql-mesh/store@0.95.1
  - @graphql-mesh/utils@0.95.1

## 0.95.0

### Patch Changes

- [#5749](https://github.com/Urigo/graphql-mesh/pull/5749)
  [`bb50c4f94`](https://github.com/Urigo/graphql-mesh/commit/bb50c4f941caa59d69186d1415dce5773596e8bc)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Removed dependency
    [`@graphql-tools/utils@^9.2.1 || ^10.0.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/9.2.1)
    (from `peerDependencies`)

- [#5749](https://github.com/Urigo/graphql-mesh/pull/5749)
  [`bb50c4f94`](https://github.com/Urigo/graphql-mesh/commit/bb50c4f941caa59d69186d1415dce5773596e8bc)
  Thanks [@ardatan](https://github.com/ardatan)! - Avoid extra promises

- Updated dependencies
  [[`bb50c4f94`](https://github.com/Urigo/graphql-mesh/commit/bb50c4f941caa59d69186d1415dce5773596e8bc)]:
  - @graphql-mesh/types@0.95.0
  - json-machete@0.95.0
  - @omnigraph/json-schema@0.95.0
  - @graphql-mesh/store@0.95.0
  - @graphql-mesh/utils@0.95.0

## 0.94.9

### Patch Changes

- Updated dependencies
  [[`513512887`](https://github.com/Urigo/graphql-mesh/commit/5135128872392291df84c44158f4fcba13cf5b5e),
  [`d1310cdff`](https://github.com/Urigo/graphql-mesh/commit/d1310cdff53c53d5342e28b7c0c1af1dd25c6c75)]:
  - @omnigraph/json-schema@0.94.9
  - @graphql-mesh/utils@0.94.6
  - json-machete@0.94.6
  - @graphql-mesh/store@0.94.6
  - @graphql-mesh/types@0.94.6

## 0.94.8

### Patch Changes

- Updated dependencies
  [[`f11e9b307`](https://github.com/Urigo/graphql-mesh/commit/f11e9b307f1336d5ead9a75befdb61de963c6c5b)]:
  - @graphql-mesh/utils@0.94.5
  - json-machete@0.94.5
  - @omnigraph/json-schema@0.94.8
  - @graphql-mesh/store@0.94.5
  - @graphql-mesh/types@0.94.5

## 0.94.7

### Patch Changes

- Updated dependencies
  [[`52673c705`](https://github.com/Urigo/graphql-mesh/commit/52673c7054a677908902e9249bc7e701923ff1b3),
  [`ff1678eea`](https://github.com/Urigo/graphql-mesh/commit/ff1678eeabec67edaa4991b938ef81437cd9361e)]:
  - @graphql-mesh/store@0.94.4
  - @graphql-mesh/types@0.94.4
  - json-machete@0.94.4
  - @omnigraph/json-schema@0.94.7
  - @graphql-mesh/utils@0.94.4

## 0.94.6

### Patch Changes

- Updated dependencies
  [[`fba66c6fc`](https://github.com/Urigo/graphql-mesh/commit/fba66c6fc7a0ca15393df8ae5382d97eb0ae8fcf)]:
  - @graphql-mesh/string-interpolation@0.5.1
  - @omnigraph/json-schema@0.94.6
  - @graphql-mesh/utils@0.94.3
  - json-machete@0.94.3
  - @graphql-mesh/store@0.94.3
  - @graphql-mesh/types@0.94.3

## 0.94.5

### Patch Changes

- Updated dependencies
  [[`d0d4917f4`](https://github.com/Urigo/graphql-mesh/commit/d0d4917f405d7d6acfba62abef38909e1398ce7c)]:
  - @graphql-mesh/types@0.94.2
  - json-machete@0.94.2
  - @omnigraph/json-schema@0.94.5
  - @graphql-mesh/store@0.94.2
  - @graphql-mesh/utils@0.94.2

## 0.94.4

### Patch Changes

- Updated dependencies
  [[`b85a5b1d3`](https://github.com/Urigo/graphql-mesh/commit/b85a5b1d37f4d1c778c6a3527fe60e39fb8b3e94)]:
  - @graphql-mesh/store@0.94.1
  - @graphql-mesh/types@0.94.1
  - json-machete@0.94.1
  - @omnigraph/json-schema@0.94.4
  - @graphql-mesh/utils@0.94.1

## 0.94.3

### Patch Changes

- Updated dependencies
  [[`298e1c180`](https://github.com/Urigo/graphql-mesh/commit/298e1c18067585b0b65ba444d55f005277dfb4d1)]:
  - @omnigraph/json-schema@0.94.3

## 0.94.2

### Patch Changes

- Updated dependencies
  [[`98a5ccc55`](https://github.com/Urigo/graphql-mesh/commit/98a5ccc55eb68f4e45acc134573c3baa36dc6aae)]:
  - @omnigraph/json-schema@0.94.2

## 0.94.1

### Patch Changes

- Updated dependencies
  [[`1e9710693`](https://github.com/Urigo/graphql-mesh/commit/1e9710693085ed4932690653b1fe81e381727088)]:
  - @omnigraph/json-schema@0.94.1

## 0.94.0

### Minor Changes

- [#5449](https://github.com/Urigo/graphql-mesh/pull/5449)
  [`ef520d91e`](https://github.com/Urigo/graphql-mesh/commit/ef520d91e6d1800ed63ef016ed74084261788371)
  Thanks [@ardatan](https://github.com/ardatan)! - Drop Node 14 support and require Node 16 or
  higher

### Patch Changes

- [#5421](https://github.com/Urigo/graphql-mesh/pull/5421)
  [`7fcc4e566`](https://github.com/Urigo/graphql-mesh/commit/7fcc4e566a4fbba5dd6ecb248ddfb95e4c270417)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@omnigraph/json-schema@0.93.2` ↗︎](https://www.npmjs.com/package/@omnigraph/json-schema/v/0.93.2)
    (from `0.93.1`, in `dependencies`)

- [#5446](https://github.com/Urigo/graphql-mesh/pull/5446)
  [`e881ea609`](https://github.com/Urigo/graphql-mesh/commit/e881ea609a1d355356c1dc04c7a42b00b6e86e0d)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^9.2.1 || ^10.0.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/9.2.1)
    (from `^9.2.1`, in `peerDependencies`)
- Updated dependencies
  [[`e881ea609`](https://github.com/Urigo/graphql-mesh/commit/e881ea609a1d355356c1dc04c7a42b00b6e86e0d),
  [`e881ea609`](https://github.com/Urigo/graphql-mesh/commit/e881ea609a1d355356c1dc04c7a42b00b6e86e0d),
  [`3d9218360`](https://github.com/Urigo/graphql-mesh/commit/3d9218360dff838b9d3c731c92b3b6e8ad52e2c7),
  [`e881ea609`](https://github.com/Urigo/graphql-mesh/commit/e881ea609a1d355356c1dc04c7a42b00b6e86e0d),
  [`4296a55f4`](https://github.com/Urigo/graphql-mesh/commit/4296a55f4a6fb1c8e1701403cfe88067255ae9b7),
  [`e881ea609`](https://github.com/Urigo/graphql-mesh/commit/e881ea609a1d355356c1dc04c7a42b00b6e86e0d),
  [`e881ea609`](https://github.com/Urigo/graphql-mesh/commit/e881ea609a1d355356c1dc04c7a42b00b6e86e0d),
  [`bc438f835`](https://github.com/Urigo/graphql-mesh/commit/bc438f83549599a544d956ccbb931cf44fb834f4),
  [`e881ea609`](https://github.com/Urigo/graphql-mesh/commit/e881ea609a1d355356c1dc04c7a42b00b6e86e0d),
  [`bc438f835`](https://github.com/Urigo/graphql-mesh/commit/bc438f83549599a544d956ccbb931cf44fb834f4),
  [`01fb0cc85`](https://github.com/Urigo/graphql-mesh/commit/01fb0cc858dfbf2cd931d1b08b0749a0b82b232c),
  [`ef520d91e`](https://github.com/Urigo/graphql-mesh/commit/ef520d91e6d1800ed63ef016ed74084261788371),
  [`ba449bcae`](https://github.com/Urigo/graphql-mesh/commit/ba449bcae85de4731796e6d1ec02273149807afa),
  [`3039224b2`](https://github.com/Urigo/graphql-mesh/commit/3039224b2d9f25c2e203fba6ed7aa461cfa4424f)]:
  - @graphql-mesh/cross-helpers@0.4.0
  - @graphql-mesh/store@0.94.0
  - @graphql-mesh/string-interpolation@0.5.0
  - @graphql-mesh/types@0.94.0
  - @graphql-mesh/utils@0.94.0
  - @omnigraph/json-schema@0.94.0
  - json-machete@0.94.0

## 0.93.2

### Patch Changes

- Updated dependencies
  [[`272c3f9b4`](https://github.com/Urigo/graphql-mesh/commit/272c3f9b4c7f68672e81c05cda5da5ef0e571d88),
  [`5a6b66034`](https://github.com/Urigo/graphql-mesh/commit/5a6b6603437b93f8543c3bf35668c64f1a8a510c),
  [`0db5f9127`](https://github.com/Urigo/graphql-mesh/commit/0db5f912789cbcf5d197f4985a5f9d364b32fc27)]:
  - @omnigraph/json-schema@0.93.2

## 0.93.1

### Patch Changes

- [#5365](https://github.com/Urigo/graphql-mesh/pull/5365)
  [`1dd9a6940`](https://github.com/Urigo/graphql-mesh/commit/1dd9a694092094c7f00c6ca53686becadee62cb8)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@omnigraph/json-schema@0.93.0` ↗︎](https://www.npmjs.com/package/@omnigraph/json-schema/v/0.93.0)
    (from `1.0.0`, in `dependencies`)
  - Updated dependency
    [`json-machete@0.93.0` ↗︎](https://www.npmjs.com/package/json-machete/v/0.93.0) (from `1.0.0`, in
    `dependencies`)
  - Updated dependency
    [`@graphql-mesh/store@^0.93.0` ↗︎](https://www.npmjs.com/package/@graphql-mesh/store/v/0.93.0)
    (from `^1.0.0`, in `peerDependencies`)
  - Updated dependency
    [`@graphql-mesh/types@^0.93.0` ↗︎](https://www.npmjs.com/package/@graphql-mesh/types/v/0.93.0)
    (from `^1.0.0`, in `peerDependencies`)
  - Updated dependency
    [`@graphql-mesh/utils@^0.93.0` ↗︎](https://www.npmjs.com/package/@graphql-mesh/utils/v/0.93.0)
    (from `^1.0.0`, in `peerDependencies`)
- Updated dependencies
  [[`1dd9a6940`](https://github.com/Urigo/graphql-mesh/commit/1dd9a694092094c7f00c6ca53686becadee62cb8),
  [`1dd9a6940`](https://github.com/Urigo/graphql-mesh/commit/1dd9a694092094c7f00c6ca53686becadee62cb8),
  [`1dd9a6940`](https://github.com/Urigo/graphql-mesh/commit/1dd9a694092094c7f00c6ca53686becadee62cb8),
  [`1dd9a6940`](https://github.com/Urigo/graphql-mesh/commit/1dd9a694092094c7f00c6ca53686becadee62cb8),
  [`1dd9a6940`](https://github.com/Urigo/graphql-mesh/commit/1dd9a694092094c7f00c6ca53686becadee62cb8)]:
  - @graphql-mesh/store@0.93.1
  - @graphql-mesh/types@0.93.1
  - @graphql-mesh/utils@0.93.1
  - @omnigraph/json-schema@0.93.1
  - json-machete@0.93.1

## 1.0.0

### Patch Changes

- Updated dependencies
  [[`cff645677`](https://github.com/Urigo/graphql-mesh/commit/cff645677c680e248ed718e5bb98ece5a41f9c0f),
  [`cff645677`](https://github.com/Urigo/graphql-mesh/commit/cff645677c680e248ed718e5bb98ece5a41f9c0f),
  [`72fe781c1`](https://github.com/Urigo/graphql-mesh/commit/72fe781c15f20ad2af792b8245aedfdcc742e048),
  [`a597261db`](https://github.com/Urigo/graphql-mesh/commit/a597261dbb4f18c47bf7323695e853950ae500df)]:
  - @graphql-mesh/types@1.0.0
  - @graphql-mesh/utils@1.0.0
  - json-machete@1.0.0
  - @omnigraph/json-schema@1.0.0
  - @graphql-mesh/store@1.0.0

## 0.38.0

### Minor Changes

- [#5261](https://github.com/Urigo/graphql-mesh/pull/5261)
  [`a1e08193b`](https://github.com/Urigo/graphql-mesh/commit/a1e08193be3ac8cab5f6f8c84025f934134369b6)
  Thanks [@ardatan](https://github.com/ardatan)! - `timeout` option for HTTP requests

### Patch Changes

- Updated dependencies
  [[`870de5dae`](https://github.com/Urigo/graphql-mesh/commit/870de5dae08a7e43d9aa0f52d5d504cffb4d8fc8),
  [`aea134764`](https://github.com/Urigo/graphql-mesh/commit/aea1347645c322437ed6ccfadabcfc23065bc9c8),
  [`a1e08193b`](https://github.com/Urigo/graphql-mesh/commit/a1e08193be3ac8cab5f6f8c84025f934134369b6),
  [`c14a6af5e`](https://github.com/Urigo/graphql-mesh/commit/c14a6af5e16c03dfe60617738ed8610f81bc9ae8),
  [`abc0c8747`](https://github.com/Urigo/graphql-mesh/commit/abc0c8747b274e011f5b8387233fe96d4f702035),
  [`6aa7da6f8`](https://github.com/Urigo/graphql-mesh/commit/6aa7da6f8492adb1af5598e501d089b7b008637a)]:
  - @graphql-mesh/types@0.91.13
  - @omnigraph/json-schema@0.39.0
  - @graphql-mesh/string-interpolation@0.4.4
  - @graphql-mesh/utils@0.43.21

## 0.37.24

### Patch Changes

- [#5252](https://github.com/Urigo/graphql-mesh/pull/5252)
  [`c90eb5ac6`](https://github.com/Urigo/graphql-mesh/commit/c90eb5ac631507de1f49db68ca681193cc5a20b5)
  Thanks [@ardatan](https://github.com/ardatan)! - Make shared packages peer dependency

- Updated dependencies
  [[`c90eb5ac6`](https://github.com/Urigo/graphql-mesh/commit/c90eb5ac631507de1f49db68ca681193cc5a20b5)]:
  - @graphql-mesh/string-interpolation@0.4.3
  - @omnigraph/json-schema@0.38.24
  - @graphql-mesh/cross-helpers@0.3.4
  - json-machete@0.18.20
  - @graphql-mesh/store@0.9.20
  - @graphql-mesh/types@0.91.12
  - @graphql-mesh/utils@0.43.20

## 0.37.23

### Patch Changes

- [#5249](https://github.com/Urigo/graphql-mesh/pull/5249)
  [`9854f62b1`](https://github.com/Urigo/graphql-mesh/commit/9854f62b16981308247c0aeacd1724498e9e9963)
  Thanks [@ardatan](https://github.com/ardatan)! - Fix module import issues

- Updated dependencies
  [[`7e7096695`](https://github.com/Urigo/graphql-mesh/commit/7e709669564fa427332b8af00bc66234485f3d54),
  [`7e7096695`](https://github.com/Urigo/graphql-mesh/commit/7e709669564fa427332b8af00bc66234485f3d54)]:
  - @graphql-mesh/types@0.91.11
  - @omnigraph/json-schema@0.38.23
  - json-machete@0.18.19
  - @graphql-mesh/store@0.9.19
  - @graphql-mesh/utils@0.43.19

## 0.37.22

### Patch Changes

- Updated dependencies
  [[`3f658a771`](https://github.com/Urigo/graphql-mesh/commit/3f658a7711cd68bc7451c1494699c5ffb8e919ce),
  [`3f658a771`](https://github.com/Urigo/graphql-mesh/commit/3f658a7711cd68bc7451c1494699c5ffb8e919ce),
  [`3f658a771`](https://github.com/Urigo/graphql-mesh/commit/3f658a7711cd68bc7451c1494699c5ffb8e919ce)]:
  - @omnigraph/json-schema@0.38.22
  - @graphql-mesh/utils@0.43.18
  - json-machete@0.18.18
  - @graphql-mesh/store@0.9.18
  - @graphql-mesh/types@0.91.10

## 0.37.21

### Patch Changes

- Updated dependencies
  [[`a272fdbca`](https://github.com/Urigo/graphql-mesh/commit/a272fdbca655b17119fb1dcb1c44498f387b1edc)]:
  - @graphql-mesh/types@0.91.9
  - json-machete@0.18.17
  - @omnigraph/json-schema@0.38.21
  - @graphql-mesh/store@0.9.17
  - @graphql-mesh/utils@0.43.17

## 0.37.20

### Patch Changes

- Updated dependencies
  [[`b86d420d4`](https://github.com/Urigo/graphql-mesh/commit/b86d420d4fdf1132f3485c35087aaecbce45a728)]:
  - @graphql-mesh/store@0.9.16
  - @graphql-mesh/types@0.91.8
  - json-machete@0.18.16
  - @omnigraph/json-schema@0.38.20
  - @graphql-mesh/utils@0.43.16

## 0.37.19

### Patch Changes

- Updated dependencies
  [[`30d4c7cac`](https://github.com/Urigo/graphql-mesh/commit/30d4c7cacfd904076863808e7f82316dd791f08b)]:
  - @omnigraph/json-schema@0.38.19

## 0.37.18

### Patch Changes

- Updated dependencies
  [[`accc99a6e`](https://github.com/Urigo/graphql-mesh/commit/accc99a6e54bbd62fd99057813c692b7149a6c4a)]:
  - @omnigraph/json-schema@0.38.18

## 0.37.17

### Patch Changes

- Updated dependencies
  [[`fa2c010c1`](https://github.com/Urigo/graphql-mesh/commit/fa2c010c13f95ce401c345a1330d8fddabeebc17)]:
  - @graphql-mesh/utils@0.43.15
  - json-machete@0.18.15
  - @omnigraph/json-schema@0.38.17
  - @graphql-mesh/store@0.9.15
  - @graphql-mesh/types@0.91.7

## 0.37.16

### Patch Changes

- Updated dependencies
  [[`0b438c329`](https://github.com/Urigo/graphql-mesh/commit/0b438c32950f524db65163d67f6a64f451214391),
  [`0b438c329`](https://github.com/Urigo/graphql-mesh/commit/0b438c32950f524db65163d67f6a64f451214391)]:
  - @graphql-mesh/types@0.91.6
  - @graphql-mesh/utils@0.43.14
  - json-machete@0.18.14
  - @omnigraph/json-schema@0.38.16
  - @graphql-mesh/store@0.9.14

## 0.37.15

### Patch Changes

- Updated dependencies
  [[`5c19f8d6f`](https://github.com/Urigo/graphql-mesh/commit/5c19f8d6f79f2d9bfbeb6458c8dc7a1729c37db9)]:
  - @graphql-mesh/types@0.91.5
  - json-machete@0.18.13
  - @omnigraph/json-schema@0.38.15
  - @graphql-mesh/store@0.9.13
  - @graphql-mesh/utils@0.43.13

## 0.37.14

### Patch Changes

- Updated dependencies
  [[`63ab17f0b`](https://github.com/Urigo/graphql-mesh/commit/63ab17f0bd402b5a3923d752ba715f556f3beadd)]:
  - @graphql-mesh/types@0.91.4
  - json-machete@0.18.12
  - @omnigraph/json-schema@0.38.14
  - @graphql-mesh/store@0.9.12
  - @graphql-mesh/utils@0.43.12

## 0.37.13

### Patch Changes

- Updated dependencies
  [[`bb58a5d9e`](https://github.com/Urigo/graphql-mesh/commit/bb58a5d9e41fd359180da97d8c1b5d628fa31ad3)]:
  - json-machete@0.18.11
  - @omnigraph/json-schema@0.38.13

## 0.37.12

### Patch Changes

- Updated dependencies
  [[`8c9c39cf5`](https://github.com/Urigo/graphql-mesh/commit/8c9c39cf56c0cd0e3e3908b5c54cb4c1bca4151e),
  [`8c9c39cf5`](https://github.com/Urigo/graphql-mesh/commit/8c9c39cf56c0cd0e3e3908b5c54cb4c1bca4151e)]:
  - @graphql-mesh/types@0.91.3
  - @graphql-mesh/utils@0.43.11
  - json-machete@0.18.10
  - @omnigraph/json-schema@0.38.12
  - @graphql-mesh/store@0.9.11

## 0.37.11

### Patch Changes

- Updated dependencies
  [[`975715275`](https://github.com/Urigo/graphql-mesh/commit/9757152751e37062bca4ba114bee65a0c79a3d4d),
  [`989a47802`](https://github.com/Urigo/graphql-mesh/commit/989a478027b703ab969d529f09bc83071fe4f96f)]:
  - @graphql-mesh/cross-helpers@0.3.3
  - json-machete@0.18.9
  - @graphql-mesh/types@0.91.2
  - @omnigraph/json-schema@0.38.11
  - @graphql-mesh/store@0.9.10
  - @graphql-mesh/utils@0.43.10

## 0.37.10

### Patch Changes

- Updated dependencies
  [[`d694ccc1f`](https://github.com/Urigo/graphql-mesh/commit/d694ccc1f5a2cbc3ed97778a3210594005f2830b)]:
  - @graphql-mesh/utils@0.43.9
  - json-machete@0.18.8
  - @omnigraph/json-schema@0.38.10
  - @graphql-mesh/store@0.9.9
  - @graphql-mesh/types@0.91.1

## 0.37.9

### Patch Changes

- [#5091](https://github.com/Urigo/graphql-mesh/pull/5091)
  [`89bb72165`](https://github.com/Urigo/graphql-mesh/commit/89bb7216580a05740a377962ae988a3674b6282e)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@9.2.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/9.2.1)
    (from `9.1.4`, in `dependencies`)
- Updated dependencies
  [[`89bb72165`](https://github.com/Urigo/graphql-mesh/commit/89bb7216580a05740a377962ae988a3674b6282e),
  [`89bb72165`](https://github.com/Urigo/graphql-mesh/commit/89bb7216580a05740a377962ae988a3674b6282e),
  [`89bb72165`](https://github.com/Urigo/graphql-mesh/commit/89bb7216580a05740a377962ae988a3674b6282e),
  [`89bb72165`](https://github.com/Urigo/graphql-mesh/commit/89bb7216580a05740a377962ae988a3674b6282e),
  [`89bb72165`](https://github.com/Urigo/graphql-mesh/commit/89bb7216580a05740a377962ae988a3674b6282e),
  [`e246b4d63`](https://github.com/Urigo/graphql-mesh/commit/e246b4d63b3c7f2b56c5447d771cc68f6fd6b354),
  [`89bb72165`](https://github.com/Urigo/graphql-mesh/commit/89bb7216580a05740a377962ae988a3674b6282e),
  [`7e8bb87dd`](https://github.com/Urigo/graphql-mesh/commit/7e8bb87ddf4cb1210db6873334bdd18007cc0552)]:
  - @graphql-mesh/cross-helpers@0.3.2
  - @graphql-mesh/store@0.9.8
  - @graphql-mesh/types@0.91.0
  - @graphql-mesh/utils@0.43.8
  - @omnigraph/json-schema@0.38.9
  - json-machete@0.18.7

## 0.37.8

### Patch Changes

- Updated dependencies
  [[`2005d2b28`](https://github.com/Urigo/graphql-mesh/commit/2005d2b2864b13ae163e86b9ea6627f2a4b2ff72),
  [`2005d2b28`](https://github.com/Urigo/graphql-mesh/commit/2005d2b2864b13ae163e86b9ea6627f2a4b2ff72),
  [`bcf29dfd0`](https://github.com/Urigo/graphql-mesh/commit/bcf29dfd02d19cf5c770b83fc627f059569a0fac)]:
  - @graphql-mesh/types@0.90.0
  - @graphql-mesh/utils@0.43.7
  - json-machete@0.18.6
  - @omnigraph/json-schema@0.38.8
  - @graphql-mesh/store@0.9.7

## 0.37.7

### Patch Changes

- Updated dependencies
  [[`ed5843d8a`](https://github.com/Urigo/graphql-mesh/commit/ed5843d8a771045eed61cdad33b72734666577d5),
  [`ed5843d8a`](https://github.com/Urigo/graphql-mesh/commit/ed5843d8a771045eed61cdad33b72734666577d5)]:
  - @graphql-mesh/types@0.89.5
  - @graphql-mesh/utils@0.43.6
  - json-machete@0.18.5
  - @omnigraph/json-schema@0.38.7
  - @graphql-mesh/store@0.9.6

## 0.37.6

### Patch Changes

- [#5028](https://github.com/Urigo/graphql-mesh/pull/5028)
  [`994813331`](https://github.com/Urigo/graphql-mesh/commit/99481333186e8471207e21ad14c7883f7215ce1c)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@9.1.4` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/9.1.4)
    (from `9.1.3`, in `dependencies`)
- Updated dependencies
  [[`994813331`](https://github.com/Urigo/graphql-mesh/commit/99481333186e8471207e21ad14c7883f7215ce1c),
  [`994813331`](https://github.com/Urigo/graphql-mesh/commit/99481333186e8471207e21ad14c7883f7215ce1c),
  [`994813331`](https://github.com/Urigo/graphql-mesh/commit/99481333186e8471207e21ad14c7883f7215ce1c),
  [`994813331`](https://github.com/Urigo/graphql-mesh/commit/99481333186e8471207e21ad14c7883f7215ce1c),
  [`ad938f485`](https://github.com/Urigo/graphql-mesh/commit/ad938f485a9b881a0379284ac582c6c599aa1117),
  [`bb5abc15d`](https://github.com/Urigo/graphql-mesh/commit/bb5abc15d8ff9227f5fc9fafe78d1befc7ae0797),
  [`994813331`](https://github.com/Urigo/graphql-mesh/commit/99481333186e8471207e21ad14c7883f7215ce1c),
  [`c015b02a1`](https://github.com/Urigo/graphql-mesh/commit/c015b02a1aa50e4d760c3fd59f76dc5dfe587664),
  [`fb9113d5b`](https://github.com/Urigo/graphql-mesh/commit/fb9113d5bfc4865d51f9cb1bd3236c7c0c27b170),
  [`ad938f485`](https://github.com/Urigo/graphql-mesh/commit/ad938f485a9b881a0379284ac582c6c599aa1117),
  [`994813331`](https://github.com/Urigo/graphql-mesh/commit/99481333186e8471207e21ad14c7883f7215ce1c),
  [`1a3642884`](https://github.com/Urigo/graphql-mesh/commit/1a364288400848e9b238bfdd4e98323f38a88289),
  [`debb1c80e`](https://github.com/Urigo/graphql-mesh/commit/debb1c80ef94af789c7e9eda2ceea882f3d2c83b),
  [`d573d203f`](https://github.com/Urigo/graphql-mesh/commit/d573d203f8bb04ff75cb4d83ba0deaa2bf9818a7)]:
  - @graphql-mesh/cross-helpers@0.3.1
  - @graphql-mesh/store@0.9.5
  - @graphql-mesh/types@0.89.4
  - @graphql-mesh/utils@0.43.5
  - @omnigraph/json-schema@0.38.6
  - @graphql-mesh/string-interpolation@0.4.2
  - json-machete@0.18.4

## 0.37.5

### Patch Changes

- [#4975](https://github.com/Urigo/graphql-mesh/pull/4975)
  [`c6aef2bc8`](https://github.com/Urigo/graphql-mesh/commit/c6aef2bc8f69c857d8b71f9afcbb37b110c9fb6d)
  Thanks [@ardatan](https://github.com/ardatan)! - Better process cleanup strategy to prevent
  unexpected errors from WS instance

- Updated dependencies
  [[`99f4c84e6`](https://github.com/Urigo/graphql-mesh/commit/99f4c84e619996bc4f392bc81c33022b8678e0d9),
  [`99f4c84e6`](https://github.com/Urigo/graphql-mesh/commit/99f4c84e619996bc4f392bc81c33022b8678e0d9)]:
  - @graphql-mesh/types@0.89.3
  - @graphql-mesh/utils@0.43.4
  - json-machete@0.18.3
  - @omnigraph/json-schema@0.38.5
  - @graphql-mesh/store@0.9.4

## 0.37.4

### Patch Changes

- Updated dependencies
  [[`839e2458f`](https://github.com/Urigo/graphql-mesh/commit/839e2458f57fb57105a6b35c9b9a777c53c834f0)]:
  - @omnigraph/json-schema@0.38.4

## 0.37.3

### Patch Changes

- Updated dependencies
  [[`deb9912e0`](https://github.com/Urigo/graphql-mesh/commit/deb9912e0bc2ae782c9570b60a7224b47af341eb)]:
  - @omnigraph/json-schema@0.38.3
  - @graphql-mesh/string-interpolation@0.4.1
  - @graphql-mesh/types@0.89.2
  - @graphql-mesh/utils@0.43.3
  - json-machete@0.18.2
  - @graphql-mesh/store@0.9.3

## 0.37.2

### Patch Changes

- Updated dependencies
  [[`f1c2e20e5`](https://github.com/Urigo/graphql-mesh/commit/f1c2e20e5228425dc220986d85653fc7f3811e43),
  [`f1c2e20e5`](https://github.com/Urigo/graphql-mesh/commit/f1c2e20e5228425dc220986d85653fc7f3811e43)]:
  - @graphql-mesh/types@0.89.1
  - @graphql-mesh/utils@0.43.2
  - json-machete@0.18.1
  - @omnigraph/json-schema@0.38.2
  - @graphql-mesh/store@0.9.2

## 0.37.1

### Patch Changes

- Updated dependencies
  [[`d880342f6`](https://github.com/Urigo/graphql-mesh/commit/d880342f63926df994b66157d3781b0ae090648c)]:
  - @omnigraph/json-schema@0.38.1

## 0.37.0

### Minor Changes

- [#4767](https://github.com/Urigo/graphql-mesh/pull/4767)
  [`3edaa00ac`](https://github.com/Urigo/graphql-mesh/commit/3edaa00ac772d519e351e620bfa670514db886e5)
  Thanks [@ardatan](https://github.com/ardatan)! - _BREAKING_ - Neo4J handler's `url` changed to
  `endpoint` to be consistent with other handlers _BREAKING_ - Neo4J handler's `typeDefs` changed to
  `source` to be consistent with other handlers _BREAKING_ - OData handler's `url` changed to
  `endpoint` to be consistent with other handlers _BREAKING_ - OData handler's `metadata` changed to
  `source` to be consistent with other handlers _BREAKING_ - OpenAPI handler's `baseUrl` changed to
  `endpoint` to be consistent with other handlers _BREAKING_ - RAML handler's `baseUrl` changed to
  `endpoint` to be consistent with other handlers _BREAKING_ - RAML handler's `ramlFilePath` changed
  to `source` to be consistent with other handlers

### Patch Changes

- Updated dependencies
  [[`3edaa00ac`](https://github.com/Urigo/graphql-mesh/commit/3edaa00ac772d519e351e620bfa670514db886e5)]:
  - json-machete@0.18.0
  - @omnigraph/json-schema@0.38.0
  - @graphql-mesh/types@0.89.0
  - @graphql-mesh/store@0.9.1
  - @graphql-mesh/utils@0.43.1

## 0.36.0

### Minor Changes

- [#4821](https://github.com/Urigo/graphql-mesh/pull/4821)
  [`1a28c92c2`](https://github.com/Urigo/graphql-mesh/commit/1a28c92c2d67b89b48581b7bb1414d1404428cdb)
  Thanks [@ardatan](https://github.com/ardatan)! - Update build flow to fully support both CommonJS
  and ESM

### Patch Changes

- [#4901](https://github.com/Urigo/graphql-mesh/pull/4901)
  [`500a4504c`](https://github.com/Urigo/graphql-mesh/commit/500a4504c734ee1eaf55daa2296789096034513f)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@9.1.3` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/9.1.3)
    (from `9.1.1`, in `dependencies`)
- Updated dependencies
  [[`500a4504c`](https://github.com/Urigo/graphql-mesh/commit/500a4504c734ee1eaf55daa2296789096034513f),
  [`500a4504c`](https://github.com/Urigo/graphql-mesh/commit/500a4504c734ee1eaf55daa2296789096034513f),
  [`5ed3435b8`](https://github.com/Urigo/graphql-mesh/commit/5ed3435b8fdfd115566ef548f044884628d39211),
  [`500a4504c`](https://github.com/Urigo/graphql-mesh/commit/500a4504c734ee1eaf55daa2296789096034513f),
  [`500a4504c`](https://github.com/Urigo/graphql-mesh/commit/500a4504c734ee1eaf55daa2296789096034513f),
  [`500a4504c`](https://github.com/Urigo/graphql-mesh/commit/500a4504c734ee1eaf55daa2296789096034513f),
  [`1a28c92c2`](https://github.com/Urigo/graphql-mesh/commit/1a28c92c2d67b89b48581b7bb1414d1404428cdb),
  [`500a4504c`](https://github.com/Urigo/graphql-mesh/commit/500a4504c734ee1eaf55daa2296789096034513f)]:
  - @graphql-mesh/cross-helpers@0.3.0
  - @graphql-mesh/store@0.9.0
  - @graphql-mesh/string-interpolation@0.4.0
  - @graphql-mesh/types@0.88.0
  - @graphql-mesh/utils@0.43.0
  - @omnigraph/json-schema@0.37.0
  - json-machete@0.17.0

## 0.35.38

### Patch Changes

- Updated dependencies
  [[`eba73c626`](https://github.com/Urigo/graphql-mesh/commit/eba73c6261a2fdde8ece31915202203b70ff0e5f),
  [`979e8dcc6`](https://github.com/Urigo/graphql-mesh/commit/979e8dcc6c59f5a2f04588f8c0b6dd3e6eea3332)]:
  - @graphql-mesh/utils@0.42.9
  - @omnigraph/json-schema@0.36.11
  - json-machete@0.16.5
  - @graphql-mesh/store@0.8.65
  - @graphql-mesh/types@0.87.1

## 0.35.37

### Patch Changes

- Updated dependencies
  [[`0d9771428`](https://github.com/Urigo/graphql-mesh/commit/0d97714284a6eea31c2c9420addd4a1518584924),
  [`686b3301b`](https://github.com/Urigo/graphql-mesh/commit/686b3301b2441bc095a379d95e77686b4f5ceb70)]:
  - @graphql-mesh/types@0.87.0
  - json-machete@0.16.4
  - @omnigraph/json-schema@0.36.10
  - @graphql-mesh/store@0.8.64
  - @graphql-mesh/utils@0.42.8

## 0.35.36

### Patch Changes

- Updated dependencies
  [[`b390ecd1d`](https://github.com/Urigo/graphql-mesh/commit/b390ecd1dacd11fe74b81d6ee9b4678d9759c2e8)]:
  - @omnigraph/json-schema@0.36.9

## 0.35.35

### Patch Changes

- Updated dependencies
  [[`3d8f23adb`](https://github.com/Urigo/graphql-mesh/commit/3d8f23adb28ca102b19433eca5baf8d341ac7305)]:
  - json-machete@0.16.3
  - @omnigraph/json-schema@0.36.8

## 0.35.34

### Patch Changes

- [#4790](https://github.com/Urigo/graphql-mesh/pull/4790)
  [`8c7d96cff`](https://github.com/Urigo/graphql-mesh/commit/8c7d96cff868095216520bafebe989ec94a9df65)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@9.1.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/9.1.0)
    (from `9.0.1`, in `dependencies`)

- [#4809](https://github.com/Urigo/graphql-mesh/pull/4809)
  [`db95881b5`](https://github.com/Urigo/graphql-mesh/commit/db95881b530053064425f476ccac7d552d44af33)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@9.1.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/9.1.1)
    (from `9.1.0`, in `dependencies`)
- Updated dependencies
  [[`8c7d96cff`](https://github.com/Urigo/graphql-mesh/commit/8c7d96cff868095216520bafebe989ec94a9df65),
  [`db95881b5`](https://github.com/Urigo/graphql-mesh/commit/db95881b530053064425f476ccac7d552d44af33),
  [`8c7d96cff`](https://github.com/Urigo/graphql-mesh/commit/8c7d96cff868095216520bafebe989ec94a9df65),
  [`db95881b5`](https://github.com/Urigo/graphql-mesh/commit/db95881b530053064425f476ccac7d552d44af33),
  [`8c7d96cff`](https://github.com/Urigo/graphql-mesh/commit/8c7d96cff868095216520bafebe989ec94a9df65),
  [`990f649ef`](https://github.com/Urigo/graphql-mesh/commit/990f649ef8832bc786b89b0c15744d49a422bb03),
  [`db95881b5`](https://github.com/Urigo/graphql-mesh/commit/db95881b530053064425f476ccac7d552d44af33),
  [`8c7d96cff`](https://github.com/Urigo/graphql-mesh/commit/8c7d96cff868095216520bafebe989ec94a9df65),
  [`990f649ef`](https://github.com/Urigo/graphql-mesh/commit/990f649ef8832bc786b89b0c15744d49a422bb03),
  [`db95881b5`](https://github.com/Urigo/graphql-mesh/commit/db95881b530053064425f476ccac7d552d44af33),
  [`8c7d96cff`](https://github.com/Urigo/graphql-mesh/commit/8c7d96cff868095216520bafebe989ec94a9df65),
  [`990f649ef`](https://github.com/Urigo/graphql-mesh/commit/990f649ef8832bc786b89b0c15744d49a422bb03),
  [`db95881b5`](https://github.com/Urigo/graphql-mesh/commit/db95881b530053064425f476ccac7d552d44af33),
  [`76deb32d1`](https://github.com/Urigo/graphql-mesh/commit/76deb32d1c036bc8da171be55582ec3f7b9c5015),
  [`baa4fbf82`](https://github.com/Urigo/graphql-mesh/commit/baa4fbf82af4a8787b9cab8c99e9177e3491ecf8),
  [`8c7d96cff`](https://github.com/Urigo/graphql-mesh/commit/8c7d96cff868095216520bafebe989ec94a9df65),
  [`db95881b5`](https://github.com/Urigo/graphql-mesh/commit/db95881b530053064425f476ccac7d552d44af33),
  [`d63bd93e0`](https://github.com/Urigo/graphql-mesh/commit/d63bd93e0feedf7bcdb4dc49c22e3c09d11ee8ea),
  [`6084e4153`](https://github.com/Urigo/graphql-mesh/commit/6084e4153e49cca3341eb11017c5611f8348499a),
  [`cf9c6d5e0`](https://github.com/Urigo/graphql-mesh/commit/cf9c6d5e00e41f2403bcb9ad1a6e403390ff3ec6)]:
  - @graphql-mesh/cross-helpers@0.2.10
  - @graphql-mesh/store@0.8.63
  - @graphql-mesh/types@0.86.0
  - @graphql-mesh/utils@0.42.7
  - @omnigraph/json-schema@0.36.7
  - json-machete@0.16.2

## 0.35.33

### Patch Changes

- [#4775](https://github.com/Urigo/graphql-mesh/pull/4775)
  [`a764fe0d3`](https://github.com/Urigo/graphql-mesh/commit/a764fe0d36928cd830e79942f8ab57cd70d2602a)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@9.0.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/9.0.1)
    (from `8.13.1`, in `dependencies`)
- Updated dependencies
  [[`a764fe0d3`](https://github.com/Urigo/graphql-mesh/commit/a764fe0d36928cd830e79942f8ab57cd70d2602a),
  [`a764fe0d3`](https://github.com/Urigo/graphql-mesh/commit/a764fe0d36928cd830e79942f8ab57cd70d2602a),
  [`d9c5c1195`](https://github.com/Urigo/graphql-mesh/commit/d9c5c119522a1c4cad455d62818e07a2b8f41005),
  [`a764fe0d3`](https://github.com/Urigo/graphql-mesh/commit/a764fe0d36928cd830e79942f8ab57cd70d2602a),
  [`85e5071d0`](https://github.com/Urigo/graphql-mesh/commit/85e5071d084d5372830213511f55f4a30a17bb33),
  [`d9c5c1195`](https://github.com/Urigo/graphql-mesh/commit/d9c5c119522a1c4cad455d62818e07a2b8f41005),
  [`a764fe0d3`](https://github.com/Urigo/graphql-mesh/commit/a764fe0d36928cd830e79942f8ab57cd70d2602a),
  [`85e5071d0`](https://github.com/Urigo/graphql-mesh/commit/85e5071d084d5372830213511f55f4a30a17bb33),
  [`a764fe0d3`](https://github.com/Urigo/graphql-mesh/commit/a764fe0d36928cd830e79942f8ab57cd70d2602a),
  [`a764fe0d3`](https://github.com/Urigo/graphql-mesh/commit/a764fe0d36928cd830e79942f8ab57cd70d2602a),
  [`c55e68381`](https://github.com/Urigo/graphql-mesh/commit/c55e683816bd5668fa9e520e6e434363a2a78425)]:
  - @graphql-mesh/cross-helpers@0.2.9
  - @graphql-mesh/store@0.8.62
  - @graphql-mesh/types@0.85.7
  - @graphql-mesh/utils@0.42.6
  - @omnigraph/json-schema@0.36.6
  - json-machete@0.16.1

## 0.35.32

### Patch Changes

- [#4765](https://github.com/Urigo/graphql-mesh/pull/4765)
  [`f26714af8`](https://github.com/Urigo/graphql-mesh/commit/f26714af8afff2eb5384f7294f5d8856eb5cf20a)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@8.13.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.13.1)
    (from `8.13.0`, in `dependencies`)
- Updated dependencies
  [[`f26714af8`](https://github.com/Urigo/graphql-mesh/commit/f26714af8afff2eb5384f7294f5d8856eb5cf20a),
  [`f26714af8`](https://github.com/Urigo/graphql-mesh/commit/f26714af8afff2eb5384f7294f5d8856eb5cf20a),
  [`f26714af8`](https://github.com/Urigo/graphql-mesh/commit/f26714af8afff2eb5384f7294f5d8856eb5cf20a),
  [`f26714af8`](https://github.com/Urigo/graphql-mesh/commit/f26714af8afff2eb5384f7294f5d8856eb5cf20a),
  [`f26714af8`](https://github.com/Urigo/graphql-mesh/commit/f26714af8afff2eb5384f7294f5d8856eb5cf20a),
  [`f26714af8`](https://github.com/Urigo/graphql-mesh/commit/f26714af8afff2eb5384f7294f5d8856eb5cf20a),
  [`ee19b91c1`](https://github.com/Urigo/graphql-mesh/commit/ee19b91c1621d6ab95f503be85d1adff8d43bece)]:
  - @graphql-mesh/cross-helpers@0.2.8
  - @graphql-mesh/store@0.8.61
  - @graphql-mesh/types@0.85.6
  - @graphql-mesh/utils@0.42.5
  - @omnigraph/json-schema@0.36.5
  - json-machete@0.16.0

## 0.35.31

### Patch Changes

- Updated dependencies
  [[`d5f2d950e`](https://github.com/Urigo/graphql-mesh/commit/d5f2d950e6318a74c062c9dbc436d5e9c0e8d59d)]:
  - json-machete@0.15.14
  - @graphql-mesh/utils@0.42.4
  - @omnigraph/json-schema@0.36.4
  - @graphql-mesh/store@0.8.60
  - @graphql-mesh/types@0.85.5

## 0.35.30

### Patch Changes

- [#4745](https://github.com/Urigo/graphql-mesh/pull/4745)
  [`bfedc23d9`](https://github.com/Urigo/graphql-mesh/commit/bfedc23d978089d15d9b67320fde0e6f5ac762fd)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@8.13.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.13.0)
    (from `8.12.0`, in `dependencies`)

- [#4746](https://github.com/Urigo/graphql-mesh/pull/4746)
  [`f1ae41058`](https://github.com/Urigo/graphql-mesh/commit/f1ae410587770c3dd016f8ec9ea3c4fe5134a997)
  Thanks [@gilgardosh](https://github.com/gilgardosh)! - Add queryParamArgMap which was missing on
  config schema

- Updated dependencies
  [[`bfedc23d9`](https://github.com/Urigo/graphql-mesh/commit/bfedc23d978089d15d9b67320fde0e6f5ac762fd),
  [`bfedc23d9`](https://github.com/Urigo/graphql-mesh/commit/bfedc23d978089d15d9b67320fde0e6f5ac762fd),
  [`bfedc23d9`](https://github.com/Urigo/graphql-mesh/commit/bfedc23d978089d15d9b67320fde0e6f5ac762fd),
  [`bfedc23d9`](https://github.com/Urigo/graphql-mesh/commit/bfedc23d978089d15d9b67320fde0e6f5ac762fd),
  [`bfedc23d9`](https://github.com/Urigo/graphql-mesh/commit/bfedc23d978089d15d9b67320fde0e6f5ac762fd),
  [`bfedc23d9`](https://github.com/Urigo/graphql-mesh/commit/bfedc23d978089d15d9b67320fde0e6f5ac762fd)]:
  - @graphql-mesh/cross-helpers@0.2.7
  - @graphql-mesh/store@0.8.59
  - @graphql-mesh/types@0.85.4
  - @graphql-mesh/utils@0.42.3
  - @omnigraph/json-schema@0.36.3
  - json-machete@0.15.13

## 0.35.29

### Patch Changes

- [#4732](https://github.com/Urigo/graphql-mesh/pull/4732)
  [`704a0bd6e`](https://github.com/Urigo/graphql-mesh/commit/704a0bd6e904b4f46a24f8844834adb3bd501e56)
  Thanks [@gilgardosh](https://github.com/gilgardosh)! - dependencies updates:
  - Updated dependency
    [`json-machete@0.15.11` ↗︎](https://www.npmjs.com/package/json-machete/v/0.15.11) (from
    `0.15.10`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/types@0.85.2` ↗︎](https://www.npmjs.com/package/@graphql-mesh/types/v/0.85.2)
    (from `0.85.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/utils@0.42.1` ↗︎](https://www.npmjs.com/package/@graphql-mesh/utils/v/0.42.1)
    (from `0.42.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/store@0.8.57` ↗︎](https://www.npmjs.com/package/@graphql-mesh/store/v/0.8.57)
    (from `0.8.56`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/string-interpolation@0.3.3` ↗︎](https://www.npmjs.com/package/@graphql-mesh/string-interpolation/v/0.3.3)
    (from `0.3.2`, in `dependencies`)
  - Updated dependency
    [`@omnigraph/json-schema@0.36.1` ↗︎](https://www.npmjs.com/package/@omnigraph/json-schema/v/0.36.1)
    (from `0.36.0`, in `dependencies`)

- [#4743](https://github.com/Urigo/graphql-mesh/pull/4743)
  [`7245981d7`](https://github.com/Urigo/graphql-mesh/commit/7245981d7ffce1cfb5883564825518b0af4e5b4a)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`graphql-compose@9.0.10` ↗︎](https://www.npmjs.com/package/graphql-compose/v/9.0.10) (from
    `9.0.9`, in `dependencies`)
- Updated dependencies
  [[`704a0bd6e`](https://github.com/Urigo/graphql-mesh/commit/704a0bd6e904b4f46a24f8844834adb3bd501e56),
  [`704a0bd6e`](https://github.com/Urigo/graphql-mesh/commit/704a0bd6e904b4f46a24f8844834adb3bd501e56),
  [`704a0bd6e`](https://github.com/Urigo/graphql-mesh/commit/704a0bd6e904b4f46a24f8844834adb3bd501e56),
  [`704a0bd6e`](https://github.com/Urigo/graphql-mesh/commit/704a0bd6e904b4f46a24f8844834adb3bd501e56),
  [`7245981d7`](https://github.com/Urigo/graphql-mesh/commit/7245981d7ffce1cfb5883564825518b0af4e5b4a),
  [`704a0bd6e`](https://github.com/Urigo/graphql-mesh/commit/704a0bd6e904b4f46a24f8844834adb3bd501e56)]:
  - @graphql-mesh/store@0.8.58
  - @graphql-mesh/types@0.85.3
  - @graphql-mesh/utils@0.42.2
  - @omnigraph/json-schema@0.36.2
  - json-machete@0.15.12

## 0.35.28

### Patch Changes

- Updated dependencies
  [[`5c87cfc60`](https://github.com/Urigo/graphql-mesh/commit/5c87cfc60501213e8701482b093490ec1a5fce23),
  [`c72d904dc`](https://github.com/Urigo/graphql-mesh/commit/c72d904dc11adfd3b6ee1695b1aaeae6ab64e1e9),
  [`09c286994`](https://github.com/Urigo/graphql-mesh/commit/09c28699441cda92f79e4e9b8464e7be5f46a786),
  [`c72d904dc`](https://github.com/Urigo/graphql-mesh/commit/c72d904dc11adfd3b6ee1695b1aaeae6ab64e1e9)]:
  - @graphql-mesh/string-interpolation@0.3.3
  - @omnigraph/json-schema@0.36.1
  - @graphql-mesh/types@0.85.2
  - json-machete@0.15.11
  - @graphql-mesh/utils@0.42.1
  - @graphql-mesh/store@0.8.57

## 0.35.27

### Patch Changes

- Updated dependencies
  [[`398af2bf6`](https://github.com/Urigo/graphql-mesh/commit/398af2bf602182ca315bc8d99d2237ad1a16ee48),
  [`1d61fbcec`](https://github.com/Urigo/graphql-mesh/commit/1d61fbcecb8d5b286bb1c2e727bdf7d233c566da),
  [`a8d681274`](https://github.com/Urigo/graphql-mesh/commit/a8d6812742bbbdac53f8ecd76780459fc1950208)]:
  - @graphql-mesh/types@0.85.1
  - @graphql-mesh/utils@0.42.0
  - @omnigraph/json-schema@0.36.0
  - json-machete@0.15.10
  - @graphql-mesh/store@0.8.56

## 0.35.26

### Patch Changes

- Updated dependencies
  [[`9d3b3cdf1`](https://github.com/Urigo/graphql-mesh/commit/9d3b3cdf1f921e1906b4b9be8c837ff0504d4d5d),
  [`56f852b39`](https://github.com/Urigo/graphql-mesh/commit/56f852b393e15e384ed055bc6037a055feaa57e8)]:
  - @omnigraph/json-schema@0.35.10

## 0.35.25

### Patch Changes

- Updated dependencies
  [[`6fb57d3ba`](https://github.com/Urigo/graphql-mesh/commit/6fb57d3ba6ce68e47d9f5dbf54e57d178441fa18),
  [`814f2d516`](https://github.com/Urigo/graphql-mesh/commit/814f2d51692df593fcf368765e9c8a0ce99f46bd)]:
  - @graphql-mesh/types@0.85.0
  - json-machete@0.15.9
  - @omnigraph/json-schema@0.35.9
  - @graphql-mesh/store@0.8.55
  - @graphql-mesh/utils@0.41.22

## 0.35.24

### Patch Changes

- Updated dependencies
  [[`637e9e9d8`](https://github.com/Urigo/graphql-mesh/commit/637e9e9d8a702cf28cde48137a0f73bab7628f6d)]:
  - @graphql-mesh/types@0.84.10
  - json-machete@0.15.8
  - @omnigraph/json-schema@0.35.8
  - @graphql-mesh/store@0.8.54
  - @graphql-mesh/utils@0.41.21

## 0.35.23

### Patch Changes

- [#4633](https://github.com/Urigo/graphql-mesh/pull/4633)
  [`48171a006`](https://github.com/Urigo/graphql-mesh/commit/48171a0064c788d6e8ebed7a4f7aa67a5577cdc5)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@json-schema-tools/meta-schema@1.7.0` ↗︎](https://www.npmjs.com/package/@json-schema-tools/meta-schema/v/1.7.0)
    (from `1.6.19`, in `dependencies`)
- Updated dependencies
  [[`48171a006`](https://github.com/Urigo/graphql-mesh/commit/48171a0064c788d6e8ebed7a4f7aa67a5577cdc5),
  [`48171a006`](https://github.com/Urigo/graphql-mesh/commit/48171a0064c788d6e8ebed7a4f7aa67a5577cdc5),
  [`dd831a7d1`](https://github.com/Urigo/graphql-mesh/commit/dd831a7d1256400d1b7441cfb99b517cf856ce5b)]:
  - @omnigraph/json-schema@0.35.7
  - json-machete@0.15.7
  - @graphql-mesh/types@0.84.9
  - @graphql-mesh/store@0.8.53
  - @graphql-mesh/utils@0.41.20

## 0.35.22

### Patch Changes

- Updated dependencies
  [[`5b44abcd2`](https://github.com/Urigo/graphql-mesh/commit/5b44abcd2aaa765ee329539112d9dface063efa6)]:
  - @graphql-mesh/utils@0.41.19
  - json-machete@0.15.6
  - @omnigraph/json-schema@0.35.6
  - @graphql-mesh/store@0.8.52
  - @graphql-mesh/types@0.84.8

## 0.35.21

### Patch Changes

- Updated dependencies
  [[`ffb301435`](https://github.com/Urigo/graphql-mesh/commit/ffb3014353c17d23a03cf8001eba606c85c2043f),
  [`ffb301435`](https://github.com/Urigo/graphql-mesh/commit/ffb3014353c17d23a03cf8001eba606c85c2043f)]:
  - @graphql-mesh/types@0.84.7
  - @graphql-mesh/utils@0.41.18
  - json-machete@0.15.5
  - @omnigraph/json-schema@0.35.5
  - @graphql-mesh/store@0.8.51

## 0.35.20

### Patch Changes

- Updated dependencies
  [[`31a64714a`](https://github.com/Urigo/graphql-mesh/commit/31a64714a3e47dc41b950b3e1cfd1a49e7ff2d8a),
  [`31a64714a`](https://github.com/Urigo/graphql-mesh/commit/31a64714a3e47dc41b950b3e1cfd1a49e7ff2d8a)]:
  - @graphql-mesh/types@0.84.6
  - @graphql-mesh/utils@0.41.17
  - json-machete@0.15.4
  - @omnigraph/json-schema@0.35.4
  - @graphql-mesh/store@0.8.50

## 0.35.19

### Patch Changes

- Updated dependencies
  [[`88ab8f9ae`](https://github.com/Urigo/graphql-mesh/commit/88ab8f9ae32a4d0f52c978d625082abe075bebe4)]:
  - @graphql-mesh/utils@0.41.16
  - json-machete@0.15.3
  - @omnigraph/json-schema@0.35.3
  - @graphql-mesh/store@0.8.49
  - @graphql-mesh/types@0.84.5

## 0.35.18

### Patch Changes

- Updated dependencies
  [[`186e37bcd`](https://github.com/Urigo/graphql-mesh/commit/186e37bcd94c6eae16b30abd2f4c8b04d2ef422e)]:
  - @graphql-mesh/utils@0.41.15
  - json-machete@0.15.2
  - @omnigraph/json-schema@0.35.2
  - @graphql-mesh/store@0.8.48
  - @graphql-mesh/types@0.84.4

## 0.35.17

### Patch Changes

- Updated dependencies
  [[`93f4ed55d`](https://github.com/Urigo/graphql-mesh/commit/93f4ed55de7b9f2a55e11bf1df4ab7b4c59b3825),
  [`d08ed0e77`](https://github.com/Urigo/graphql-mesh/commit/d08ed0e77a274ceaccff6c7a2b2c80326ca5d035)]:
  - @graphql-mesh/utils@0.41.14
  - @omnigraph/json-schema@0.35.1
  - json-machete@0.15.1
  - @graphql-mesh/store@0.8.47
  - @graphql-mesh/types@0.84.3

## 0.35.16

### Patch Changes

- Updated dependencies
  [[`10f469e10`](https://github.com/Urigo/graphql-mesh/commit/10f469e109105edaa2ba4d9111bc671ba58baae8),
  [`10f469e10`](https://github.com/Urigo/graphql-mesh/commit/10f469e109105edaa2ba4d9111bc671ba58baae8),
  [`10f469e10`](https://github.com/Urigo/graphql-mesh/commit/10f469e109105edaa2ba4d9111bc671ba58baae8)]:
  - json-machete@0.15.0
  - @omnigraph/json-schema@0.35.0

## 0.35.15

### Patch Changes

- Updated dependencies
  [[`ff251e4c7`](https://github.com/Urigo/graphql-mesh/commit/ff251e4c7654306d3030774447c991788768e148)]:
  - @graphql-mesh/types@0.84.2
  - json-machete@0.14.14
  - @omnigraph/json-schema@0.34.4
  - @graphql-mesh/store@0.8.46
  - @graphql-mesh/utils@0.41.13

## 0.35.14

### Patch Changes

- Updated dependencies
  [[`b444a9c1c`](https://github.com/Urigo/graphql-mesh/commit/b444a9c1c5a48962f76e111b9121124847ea9db6)]:
  - @graphql-mesh/store@0.8.45
  - @graphql-mesh/types@0.84.1
  - json-machete@0.14.13
  - @omnigraph/json-schema@0.34.3
  - @graphql-mesh/utils@0.41.12

## 0.35.13

### Patch Changes

- Updated dependencies
  [[`3cdb71eb7`](https://github.com/Urigo/graphql-mesh/commit/3cdb71eb7e8d524497ba4cf5ce46753dc8b2d9fa)]:
  - @omnigraph/json-schema@0.34.2

## 0.35.12

### Patch Changes

- Updated dependencies
  [[`077e65c18`](https://github.com/Urigo/graphql-mesh/commit/077e65c1857aaefa2689f33decc9e72ded281c94),
  [`ee1cb6f76`](https://github.com/Urigo/graphql-mesh/commit/ee1cb6f7620f71fd824e69f4171cfef6c5d51794)]:
  - @graphql-mesh/types@0.84.0
  - json-machete@0.14.12
  - @omnigraph/json-schema@0.34.1
  - @graphql-mesh/store@0.8.44
  - @graphql-mesh/utils@0.41.11

## 0.35.11

### Patch Changes

- Updated dependencies
  [[`add1020c9`](https://github.com/Urigo/graphql-mesh/commit/add1020c903fc47850054165968ee602fe2b3cc5),
  [`80013a3cd`](https://github.com/Urigo/graphql-mesh/commit/80013a3cd836bcc6239b83b4eb0c27a7f7ef2cd7)]:
  - @graphql-mesh/store@0.8.43
  - @omnigraph/json-schema@0.34.0
  - @graphql-mesh/types@0.83.5
  - json-machete@0.14.11
  - @graphql-mesh/utils@0.41.10

## 0.35.10

### Patch Changes

- [#4439](https://github.com/Urigo/graphql-mesh/pull/4439)
  [`78599180d`](https://github.com/Urigo/graphql-mesh/commit/78599180d76f71e6d23114a0115e6338785a44d2)
  Thanks [@gilgardosh](https://github.com/gilgardosh)! - dependencies updates:
  - Updated dependency
    [`json-machete@0.14.9` ↗︎](https://www.npmjs.com/package/json-machete/v/0.14.9) (from `0.14.3`,
    in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/types@0.83.3` ↗︎](https://www.npmjs.com/package/@graphql-mesh/types/v/0.83.3)
    (from `0.82.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/utils@0.41.8` ↗︎](https://www.npmjs.com/package/@graphql-mesh/utils/v/0.41.8)
    (from `0.41.2`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/store@0.8.41` ↗︎](https://www.npmjs.com/package/@graphql-mesh/store/v/0.8.41)
    (from `0.8.35`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@8.12.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.12.0)
    (from `8.10.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/cross-helpers@0.2.5` ↗︎](https://www.npmjs.com/package/@graphql-mesh/cross-helpers/v/0.2.5)
    (from `0.2.3`, in `dependencies`)
  - Updated dependency
    [`graphql-compose@9.0.9` ↗︎](https://www.npmjs.com/package/graphql-compose/v/9.0.9) (from
    `9.0.8`, in `dependencies`)
  - Updated dependency
    [`@omnigraph/json-schema@0.33.6` ↗︎](https://www.npmjs.com/package/@omnigraph/json-schema/v/0.33.6)
    (from `0.33.0`, in `dependencies`)

- Updated dependencies
  [[`78599180d`](https://github.com/Urigo/graphql-mesh/commit/78599180d76f71e6d23114a0115e6338785a44d2),
  [`78599180d`](https://github.com/Urigo/graphql-mesh/commit/78599180d76f71e6d23114a0115e6338785a44d2),
  [`78599180d`](https://github.com/Urigo/graphql-mesh/commit/78599180d76f71e6d23114a0115e6338785a44d2),
  [`78599180d`](https://github.com/Urigo/graphql-mesh/commit/78599180d76f71e6d23114a0115e6338785a44d2),
  [`78599180d`](https://github.com/Urigo/graphql-mesh/commit/78599180d76f71e6d23114a0115e6338785a44d2),
  [`78599180d`](https://github.com/Urigo/graphql-mesh/commit/78599180d76f71e6d23114a0115e6338785a44d2),
  [`317f6b454`](https://github.com/Urigo/graphql-mesh/commit/317f6b454db59e351cf6360df5575248cb579dd4)]:
  - @graphql-mesh/cross-helpers@0.2.6
  - @graphql-mesh/store@0.8.42
  - @graphql-mesh/types@0.83.4
  - @graphql-mesh/utils@0.41.9
  - @omnigraph/json-schema@0.33.7
  - json-machete@0.14.10

## 0.35.9

### Patch Changes

- [#4466](https://github.com/Urigo/graphql-mesh/pull/4466)
  [`6f52af1c2`](https://github.com/Urigo/graphql-mesh/commit/6f52af1c2d6bf0a9de555a4d535b459ff2d8987f)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@8.12.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.12.0)
    (from `8.11.0`, in `dependencies`)

- Updated dependencies
  [[`6f52af1c2`](https://github.com/Urigo/graphql-mesh/commit/6f52af1c2d6bf0a9de555a4d535b459ff2d8987f),
  [`6f52af1c2`](https://github.com/Urigo/graphql-mesh/commit/6f52af1c2d6bf0a9de555a4d535b459ff2d8987f),
  [`6f52af1c2`](https://github.com/Urigo/graphql-mesh/commit/6f52af1c2d6bf0a9de555a4d535b459ff2d8987f),
  [`6f52af1c2`](https://github.com/Urigo/graphql-mesh/commit/6f52af1c2d6bf0a9de555a4d535b459ff2d8987f),
  [`6f52af1c2`](https://github.com/Urigo/graphql-mesh/commit/6f52af1c2d6bf0a9de555a4d535b459ff2d8987f),
  [`6f52af1c2`](https://github.com/Urigo/graphql-mesh/commit/6f52af1c2d6bf0a9de555a4d535b459ff2d8987f)]:
  - @graphql-mesh/cross-helpers@0.2.5
  - @graphql-mesh/store@0.8.41
  - @graphql-mesh/types@0.83.3
  - @graphql-mesh/utils@0.41.8
  - @omnigraph/json-schema@0.33.6
  - json-machete@0.14.9

## 0.35.8

### Patch Changes

- Updated dependencies
  [[`d84f81d94`](https://github.com/Urigo/graphql-mesh/commit/d84f81d9487ce228125863b8b283adab75daff19)]:
  - @graphql-mesh/utils@0.41.7
  - json-machete@0.14.8
  - @omnigraph/json-schema@0.33.5
  - @graphql-mesh/store@0.8.40
  - @graphql-mesh/types@0.83.2

## 0.35.7

### Patch Changes

- Updated dependencies
  [[`2a3753b5a`](https://github.com/Urigo/graphql-mesh/commit/2a3753b5a4bd23c7c89f4f08a3e55093e24902a8),
  [`2a3753b5a`](https://github.com/Urigo/graphql-mesh/commit/2a3753b5a4bd23c7c89f4f08a3e55093e24902a8),
  [`2a3753b5a`](https://github.com/Urigo/graphql-mesh/commit/2a3753b5a4bd23c7c89f4f08a3e55093e24902a8)]:
  - @graphql-mesh/utils@0.41.6
  - @omnigraph/json-schema@0.33.4
  - json-machete@0.14.7
  - @graphql-mesh/store@0.8.39
  - @graphql-mesh/types@0.83.1

## 0.35.6

### Patch Changes

- Updated dependencies
  [[`a56ebcec5`](https://github.com/Urigo/graphql-mesh/commit/a56ebcec503402fbdb3d4e3561fd2e38e4dd5c43),
  [`24afabece`](https://github.com/Urigo/graphql-mesh/commit/24afabece51aee171f902776d3f59b4a17026c49),
  [`44b868196`](https://github.com/Urigo/graphql-mesh/commit/44b86819695a298e60b1d7b6c54ae2772e8f1588)]:
  - @graphql-mesh/types@0.83.0
  - json-machete@0.14.6
  - @omnigraph/json-schema@0.33.3
  - @graphql-mesh/store@0.8.38
  - @graphql-mesh/utils@0.41.5

## 0.35.5

### Patch Changes

- [#4443](https://github.com/Urigo/graphql-mesh/pull/4443)
  [`9dac0d835`](https://github.com/Urigo/graphql-mesh/commit/9dac0d8355148d86d75bceb4c4983960e8063c53)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@8.11.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.11.0)
    (from `8.10.1`, in `dependencies`)

- Updated dependencies
  [[`9dac0d835`](https://github.com/Urigo/graphql-mesh/commit/9dac0d8355148d86d75bceb4c4983960e8063c53),
  [`9dac0d835`](https://github.com/Urigo/graphql-mesh/commit/9dac0d8355148d86d75bceb4c4983960e8063c53),
  [`9dac0d835`](https://github.com/Urigo/graphql-mesh/commit/9dac0d8355148d86d75bceb4c4983960e8063c53),
  [`9dac0d835`](https://github.com/Urigo/graphql-mesh/commit/9dac0d8355148d86d75bceb4c4983960e8063c53),
  [`9dac0d835`](https://github.com/Urigo/graphql-mesh/commit/9dac0d8355148d86d75bceb4c4983960e8063c53),
  [`9dac0d835`](https://github.com/Urigo/graphql-mesh/commit/9dac0d8355148d86d75bceb4c4983960e8063c53)]:
  - @graphql-mesh/cross-helpers@0.2.4
  - @graphql-mesh/store@0.8.37
  - @graphql-mesh/types@0.82.3
  - @graphql-mesh/utils@0.41.4
  - @omnigraph/json-schema@0.33.2
  - json-machete@0.14.5

## 0.35.4

### Patch Changes

- [#4440](https://github.com/Urigo/graphql-mesh/pull/4440)
  [`b9bb80094`](https://github.com/Urigo/graphql-mesh/commit/b9bb8009407d27440267a5e9a7ec5dbfecc9bf8f)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`graphql-compose@9.0.9` ↗︎](https://www.npmjs.com/package/graphql-compose/v/9.0.9) (from
    `9.0.8`, in `dependencies`)

- [#4440](https://github.com/Urigo/graphql-mesh/pull/4440)
  [`b9bb80094`](https://github.com/Urigo/graphql-mesh/commit/b9bb8009407d27440267a5e9a7ec5dbfecc9bf8f)
  Thanks [@ardatan](https://github.com/ardatan)! - Bump graphql-compose to fix incompatibility
  issues with non Node.js environments

- Updated dependencies
  [[`b9bb80094`](https://github.com/Urigo/graphql-mesh/commit/b9bb8009407d27440267a5e9a7ec5dbfecc9bf8f),
  [`b9bb80094`](https://github.com/Urigo/graphql-mesh/commit/b9bb8009407d27440267a5e9a7ec5dbfecc9bf8f)]:
  - @omnigraph/json-schema@0.33.1
  - @graphql-mesh/types@0.82.2
  - json-machete@0.14.4
  - @graphql-mesh/store@0.8.36
  - @graphql-mesh/utils@0.41.3

## 0.35.3

### Patch Changes

- Updated dependencies
  [[`3571324cd`](https://github.com/Urigo/graphql-mesh/commit/3571324cdca5d731d67ee1cc8829225986360409),
  [`3571324cd`](https://github.com/Urigo/graphql-mesh/commit/3571324cdca5d731d67ee1cc8829225986360409)]:
  - @omnigraph/json-schema@0.33.0
  - json-machete@0.14.3

## 0.35.2

### Patch Changes

- Updated dependencies
  [[`3165827f7`](https://github.com/Urigo/graphql-mesh/commit/3165827f74b48a914b9604b024cd1318c211aa14),
  [`e1891993c`](https://github.com/Urigo/graphql-mesh/commit/e1891993c1b638987b62ea93f5571f656f668ccc)]:
  - @graphql-mesh/types@0.82.1
  - json-machete@0.14.2
  - @omnigraph/json-schema@0.32.2
  - @graphql-mesh/store@0.8.35
  - @graphql-mesh/utils@0.41.2

## 0.35.1

### Patch Changes

- Updated dependencies
  [[`7e9482723`](https://github.com/Urigo/graphql-mesh/commit/7e94827235f4abb81d7434d26c55d4fd9a07bdd5),
  [`ca7994fad`](https://github.com/Urigo/graphql-mesh/commit/ca7994fad35d8d88e66117cb166e329ccda09bf9),
  [`ca7994fad`](https://github.com/Urigo/graphql-mesh/commit/ca7994fad35d8d88e66117cb166e329ccda09bf9)]:
  - json-machete@0.14.1
  - @graphql-mesh/types@0.82.0
  - @omnigraph/json-schema@0.32.1
  - @graphql-mesh/store@0.8.34
  - @graphql-mesh/utils@0.41.1

## 0.35.0

### Minor Changes

- [#4378](https://github.com/Urigo/graphql-mesh/pull/4378)
  [`5742f4598`](https://github.com/Urigo/graphql-mesh/commit/5742f4598fe32bbbdb78b65ea8d6e1e4723308aa)
  Thanks [@ardatan](https://github.com/ardatan)! - If an object type has a discriminator, it becomes
  an interface type and any other allOf references with that implements that interface

- [#4369](https://github.com/Urigo/graphql-mesh/pull/4369)
  [`06904b29d`](https://github.com/Urigo/graphql-mesh/commit/06904b29d36cbad1d604fff5e6558d248570e78b)
  Thanks [@gilgardosh](https://github.com/gilgardosh)! - Support non-string link parameters

- [#4369](https://github.com/Urigo/graphql-mesh/pull/4369)
  [`06904b29d`](https://github.com/Urigo/graphql-mesh/commit/06904b29d36cbad1d604fff5e6558d248570e78b)
  Thanks [@gilgardosh](https://github.com/gilgardosh)! - If you pass a function to operationHeaders,
  it takes the operation config as second parameter including path, method and other details about
  the request

- [#4376](https://github.com/Urigo/graphql-mesh/pull/4376)
  [`3473a2686`](https://github.com/Urigo/graphql-mesh/commit/3473a2686284f824b46af823ff4be42ae5c008f8)
  Thanks [@ardatan](https://github.com/ardatan)! - Support links on non-object fields

- [#4369](https://github.com/Urigo/graphql-mesh/pull/4369)
  [`06904b29d`](https://github.com/Urigo/graphql-mesh/commit/06904b29d36cbad1d604fff5e6558d248570e78b)
  Thanks [@gilgardosh](https://github.com/gilgardosh)! - Introduce "destructObject" in query
  stringify options to spread the parameter content into the query parameters in order to support
  OAS explode: true behavior with query parameters that are objects

- [#4404](https://github.com/Urigo/graphql-mesh/pull/4404)
  [`d87907736`](https://github.com/Urigo/graphql-mesh/commit/d87907736588520628acb32d9a83e3d39dba7b2f)
  Thanks [@ardatan](https://github.com/ardatan)! - New `onFetch` hook!

- [#4375](https://github.com/Urigo/graphql-mesh/pull/4375)
  [`0b3517539`](https://github.com/Urigo/graphql-mesh/commit/0b3517539024b1ae63a046c8ba6bedfb111a7395)
  Thanks [@ardatan](https://github.com/ardatan)! - `multipart/form-data` and **File Uploads**
  support (`type: string`, `format: binary`)

  If there is `type: string` and `format: binary` definitions in a schema type definition, it is
  considered as `File` scalar type and resolved as **WHATWG**
  [`File`](https://developer.mozilla.org/en-US/docs/Web/API/File) object. When the request
  content-type is `multipart/form-data`, the handler creates a **WHATWG**
  [`FormData`](https://developer.mozilla.org/en-US/docs/Web/API/File) object and puts the input
  arguments in it.

- [#4379](https://github.com/Urigo/graphql-mesh/pull/4379)
  [`7f0d02686`](https://github.com/Urigo/graphql-mesh/commit/7f0d026868b55e011d26fe41ecbb5173e9d195ed)
  Thanks [@ardatan](https://github.com/ardatan)! - Support readOnly and writeOnly. Now the fields
  flagged as writeOnly are not included in object types while writeOnly ones are not included in the
  input types, too.

### Patch Changes

- [#4380](https://github.com/Urigo/graphql-mesh/pull/4380)
  [`e69462cac`](https://github.com/Urigo/graphql-mesh/commit/e69462cac667c4ffb2d9ba35adeef15264d263fd)
  Thanks [@gilgardosh](https://github.com/gilgardosh)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@8.10.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.10.1)
    (from `8.10.0`, in `dependencies`)

- [#4389](https://github.com/Urigo/graphql-mesh/pull/4389)
  [`12ae4469a`](https://github.com/Urigo/graphql-mesh/commit/12ae4469aa89d613bfd36a87579adc1ae62c4a1f)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@8.10.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.10.1)
    (from `8.10.0`, in `dependencies`)

- Updated dependencies
  [[`e69462cac`](https://github.com/Urigo/graphql-mesh/commit/e69462cac667c4ffb2d9ba35adeef15264d263fd),
  [`12ae4469a`](https://github.com/Urigo/graphql-mesh/commit/12ae4469aa89d613bfd36a87579adc1ae62c4a1f),
  [`e69462cac`](https://github.com/Urigo/graphql-mesh/commit/e69462cac667c4ffb2d9ba35adeef15264d263fd),
  [`12ae4469a`](https://github.com/Urigo/graphql-mesh/commit/12ae4469aa89d613bfd36a87579adc1ae62c4a1f),
  [`e69462cac`](https://github.com/Urigo/graphql-mesh/commit/e69462cac667c4ffb2d9ba35adeef15264d263fd),
  [`12ae4469a`](https://github.com/Urigo/graphql-mesh/commit/12ae4469aa89d613bfd36a87579adc1ae62c4a1f),
  [`15f315959`](https://github.com/Urigo/graphql-mesh/commit/15f315959f4eb70327e3df4c97fa081b75021f5f),
  [`e69462cac`](https://github.com/Urigo/graphql-mesh/commit/e69462cac667c4ffb2d9ba35adeef15264d263fd),
  [`12ae4469a`](https://github.com/Urigo/graphql-mesh/commit/12ae4469aa89d613bfd36a87579adc1ae62c4a1f),
  [`e69462cac`](https://github.com/Urigo/graphql-mesh/commit/e69462cac667c4ffb2d9ba35adeef15264d263fd),
  [`12ae4469a`](https://github.com/Urigo/graphql-mesh/commit/12ae4469aa89d613bfd36a87579adc1ae62c4a1f),
  [`5742f4598`](https://github.com/Urigo/graphql-mesh/commit/5742f4598fe32bbbdb78b65ea8d6e1e4723308aa),
  [`06904b29d`](https://github.com/Urigo/graphql-mesh/commit/06904b29d36cbad1d604fff5e6558d248570e78b),
  [`06904b29d`](https://github.com/Urigo/graphql-mesh/commit/06904b29d36cbad1d604fff5e6558d248570e78b),
  [`3473a2686`](https://github.com/Urigo/graphql-mesh/commit/3473a2686284f824b46af823ff4be42ae5c008f8),
  [`df37c40f4`](https://github.com/Urigo/graphql-mesh/commit/df37c40f47c6c53949f5d5f71e062c09fe5e1bd0),
  [`30bac0246`](https://github.com/Urigo/graphql-mesh/commit/30bac0246d4d8e58aaee2011c1178b4334c42a88),
  [`30bac0246`](https://github.com/Urigo/graphql-mesh/commit/30bac0246d4d8e58aaee2011c1178b4334c42a88),
  [`e69462cac`](https://github.com/Urigo/graphql-mesh/commit/e69462cac667c4ffb2d9ba35adeef15264d263fd),
  [`12ae4469a`](https://github.com/Urigo/graphql-mesh/commit/12ae4469aa89d613bfd36a87579adc1ae62c4a1f),
  [`30bac0246`](https://github.com/Urigo/graphql-mesh/commit/30bac0246d4d8e58aaee2011c1178b4334c42a88),
  [`06904b29d`](https://github.com/Urigo/graphql-mesh/commit/06904b29d36cbad1d604fff5e6558d248570e78b),
  [`d87907736`](https://github.com/Urigo/graphql-mesh/commit/d87907736588520628acb32d9a83e3d39dba7b2f),
  [`0b3517539`](https://github.com/Urigo/graphql-mesh/commit/0b3517539024b1ae63a046c8ba6bedfb111a7395),
  [`7a4023a2c`](https://github.com/Urigo/graphql-mesh/commit/7a4023a2cac2dacc8e78e10dabee65427b9a5e54),
  [`7f0d02686`](https://github.com/Urigo/graphql-mesh/commit/7f0d026868b55e011d26fe41ecbb5173e9d195ed),
  [`15f315959`](https://github.com/Urigo/graphql-mesh/commit/15f315959f4eb70327e3df4c97fa081b75021f5f)]:
  - @graphql-mesh/cross-helpers@0.2.3
  - @graphql-mesh/store@0.8.33
  - @graphql-mesh/types@0.81.0
  - @graphql-mesh/utils@0.41.0
  - @omnigraph/json-schema@0.32.0
  - json-machete@0.14.0

## 0.34.1

### Patch Changes

- Updated dependencies
  [[`32b3a63c2`](https://github.com/Urigo/graphql-mesh/commit/32b3a63c29a823dde830f7571a2e5b0213e03b12)]:
  - @omnigraph/json-schema@0.31.0

## 0.34.0

### Minor Changes

- [#4356](https://github.com/Urigo/graphql-mesh/pull/4356)
  [`b5c59ffce`](https://github.com/Urigo/graphql-mesh/commit/b5c59ffceae7091f8d2b98ee548890acdbd57824)
  Thanks [@ardatan](https://github.com/ardatan)! - ## Improvements on outgoing HTTP calls
  - Now Mesh's default fetch implementation deduplicates the same GET JSON requests in the same
    execution context
  - You should pass `Accept: application/json` to make this work.
  - JSON Schema, new OpenAPI and RAML handlers now take GraphQL context as 3rd parameter. If you use
    `customFetch`, you can use that value to access Mesh internals such as the incoming `Request`
    object.

  ## HTTP Details in extensions for tracking HTTP calls

  You can add `includeHttpDetailsInExtensions: true` to your configuration file to get more
  information about HTTP calls done by Mesh during the execution in `extensions` field of the
  response.

  ![image](https://user-images.githubusercontent.com/20847995/186371035-6a327a2e-c74d-4bf4-a78f-6814b1001501.png)

### Patch Changes

- Updated dependencies
  [[`b5c59ffce`](https://github.com/Urigo/graphql-mesh/commit/b5c59ffceae7091f8d2b98ee548890acdbd57824),
  [`be79b20a5`](https://github.com/Urigo/graphql-mesh/commit/be79b20a59b14d5d79bfeb260e4ecabc58c26efb),
  [`b5c59ffce`](https://github.com/Urigo/graphql-mesh/commit/b5c59ffceae7091f8d2b98ee548890acdbd57824)]:
  - @graphql-mesh/utils@0.40.0
  - json-machete@0.13.2
  - @graphql-mesh/types@0.80.2
  - @omnigraph/json-schema@0.30.0
  - @graphql-mesh/store@0.8.32

## 0.33.2

### Patch Changes

- Updated dependencies
  [[`cd13405f5`](https://github.com/Urigo/graphql-mesh/commit/cd13405f5b358af364158c7b5fd36fa08b1d4a60)]:
  - @omnigraph/json-schema@0.29.2

## 0.33.1

### Patch Changes

- Updated dependencies
  [[`f23e14eba`](https://github.com/Urigo/graphql-mesh/commit/f23e14ebaf7c6a869207edc43b0e2a8114d0d21f)]:
  - @graphql-mesh/utils@0.39.0
  - json-machete@0.13.1
  - @omnigraph/json-schema@0.29.1
  - @graphql-mesh/store@0.8.31
  - @graphql-mesh/types@0.80.1

## 0.33.0

### Minor Changes

- [#4342](https://github.com/Urigo/graphql-mesh/pull/4342)
  [`ca6d6206b`](https://github.com/Urigo/graphql-mesh/commit/ca6d6206b02dfaa42eafa83442a04b33bbdf2db9)
  Thanks [@gilgardosh](https://github.com/gilgardosh)! - ## Some improvements on OAS handling
  - If there are no parameters defined in OAS links, the handler exposes the arguments of the
    original operation.
  - If the name of the link definition is not valid for GraphQL, the handler sanitizes it.

* [#4327](https://github.com/Urigo/graphql-mesh/pull/4327)
  [`f882aca38`](https://github.com/Urigo/graphql-mesh/commit/f882aca388380ad9dff1d618424e8a36b8607319)
  Thanks [@gilgardosh](https://github.com/gilgardosh)! - ## BREAKING CHANGES
  - Named types are no longer deduplicated automatically, so this might introduce new types on your
    side. Also the types with unknown content are always reflected as "JSON"/"Any" scalar type
  - `noDeduplicate` option has been dropped, because it is no longer needed.

### Patch Changes

- [#4343](https://github.com/Urigo/graphql-mesh/pull/4343)
  [`ab89f98cf`](https://github.com/Urigo/graphql-mesh/commit/ab89f98cf7b9a0dceb3b03aed5528b001c3f2496)
  Thanks [@gilgardosh](https://github.com/gilgardosh)! - Add \_ prefix if the type is Subscription
  to avoid conflict with the root "Subscription" type

- Updated dependencies
  [[`de7081cdb`](https://github.com/Urigo/graphql-mesh/commit/de7081cdbb4c6ddb8ff60ac15089a19f70ee3a3a),
  [`ab89f98cf`](https://github.com/Urigo/graphql-mesh/commit/ab89f98cf7b9a0dceb3b03aed5528b001c3f2496),
  [`de7081cdb`](https://github.com/Urigo/graphql-mesh/commit/de7081cdbb4c6ddb8ff60ac15089a19f70ee3a3a),
  [`ca6d6206b`](https://github.com/Urigo/graphql-mesh/commit/ca6d6206b02dfaa42eafa83442a04b33bbdf2db9),
  [`f882aca38`](https://github.com/Urigo/graphql-mesh/commit/f882aca388380ad9dff1d618424e8a36b8607319)]:
  - @omnigraph/json-schema@0.29.0
  - json-machete@0.13.0
  - @graphql-mesh/types@0.80.0
  - @graphql-mesh/store@0.8.30
  - @graphql-mesh/utils@0.38.1

## 0.32.1

### Patch Changes

- Updated dependencies
  [[`738335788`](https://github.com/Urigo/graphql-mesh/commit/7383357880685447189085204c984e632d36aa61)]:
  - @omnigraph/json-schema@0.28.0

## 0.32.0

### Minor Changes

- [#4235](https://github.com/Urigo/graphql-mesh/pull/4235)
  [`b162269f7`](https://github.com/Urigo/graphql-mesh/commit/b162269f70a90594962792ffaaa40d3a7ee9f4e4)
  Thanks [@gilgardosh](https://github.com/gilgardosh)! - - Support "$request.query" and
  "$request.path" usages in
  [OpenAPI runtime expressions](https://github.com/OAI/OpenAPI-Specification/blob/main/versions/3.0.3.md#runtimeExpression)
  - Fix `Field not found` error when an OpenAPI link refers to an operation which is not `Mutation`
  - Do not use AJV and check field names in the received object to resolve the type name for a union
    field
  - Fix `queryParams` which allows you to pass query parameters for all operations
  - Handle cookie paramters correctly defined in the OpenAPI document by trimming empty values
  - Respect the mime types defined in the OpenAPI document. Now it creates a union for each mime
    type defined in the document, and resolve it by the mime type.
  - Respect JSON examples given in the OpenAPI document correctly even if they are strings with JSON
    content.
  - Normalize(lowercase header names) and merge final operation headers correctly from different
    places `operationHeaders` from the bundle and configuration plus `headers` defined for that
    specific operation.
  - Do not ignore operationHeaders defined in the configuration even if there are some already
    defined in the bundle

  **BREAKING CHANGES:**
  - If a JSON Schema type cannot be represented in GraphQL (object without properties etc.), it will
    no longer use `Any` type but `JSON` type instead which is a scalar from `graphql-scalars`.

  - Due to the improvements in `healJSONSchema` some of types that are not named in the JSON Schema
    might be named in a different way. Please make sure the content of the types are correct and
    report us on GitHub if they are represented incorrectly.

  - UUID format is now represented as `UUID` scalar type which is a scalar from `graphql-scalars`.

  - HTTP Errors are now in a more descriptive way. If your consumer respects them strictly, they
    will probably need to update their implementation.

  ```diff
  {
    "url": "http://www.google.com/api",
    "method": "GET",
  - "status": 401,
  + "statusCode": 401,
  + "statusText": "Unauthorized",
  - "responseJson": {}
  + "responseBody": {}
  }
  ```

  - `requestSchema` and `requestSample` are no longer used for query parameters in GET operations,
    but instead we introduced new `argTypeMap` and `queryParamArgMap` to define schemas for query
    parameters.

  For JSON Schema Handler configuration, the following changes are **NEEDED**;

  ```diff
  - requestSample: { some_flag: true }
  + queryParamArgMap:
  +   some_flag: some_flag
  + argTypeMap:
  +   some_flag:
  +     type: boolean
  ```

  or just use the string interpolation;

  ```yaml
  path: /mypath?some_flag={args.some_flag}
  ```

  - Query parameters no longer uses `input`, and they become an argument of that operation directly.

  In the generated GraphQL Schema;

  ```diff
  - someOp(input: SomeInput): OpResult
  - input SomeInput {
  -  some_flag: Boolean
  - }
  + someOp(some_flag: Boolean): OpResult
  ```

  - `argTypeMap` no longer takes GraphQL type names but instead it can take JSON Schema pointer or
    JSON Schema definition itself. New `argTypeMap` can configure any argument even if it is defined
    in the headers.

  ```diff
  argTypeMap:
  - some_flag: Boolean
  + some_flag:
  +   type: boolean
  ```

### Patch Changes

- Updated dependencies
  [[`b162269f7`](https://github.com/Urigo/graphql-mesh/commit/b162269f70a90594962792ffaaa40d3a7ee9f4e4),
  [`2ad667d96`](https://github.com/Urigo/graphql-mesh/commit/2ad667d964545ed47170cfa4f9393282edc2073b)]:
  - @graphql-mesh/types@0.79.0
  - @graphql-mesh/utils@0.38.0
  - @omnigraph/json-schema@0.27.0
  - json-machete@0.12.0
  - @graphql-mesh/string-interpolation@0.3.2
  - @graphql-mesh/store@0.8.29

## 0.31.2

### Patch Changes

- [#4275](https://github.com/Urigo/graphql-mesh/pull/4275)
  [`a2e59dfdd`](https://github.com/Urigo/graphql-mesh/commit/a2e59dfdd70b8a7bc0e9d658ff1a53029757eaa2)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@8.10.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.10.0)
    (was `8.9.1`, in `dependencies`)

- Updated dependencies
  [[`a2e59dfdd`](https://github.com/Urigo/graphql-mesh/commit/a2e59dfdd70b8a7bc0e9d658ff1a53029757eaa2),
  [`a2e59dfdd`](https://github.com/Urigo/graphql-mesh/commit/a2e59dfdd70b8a7bc0e9d658ff1a53029757eaa2),
  [`991373717`](https://github.com/Urigo/graphql-mesh/commit/99137371708b7fe12b32dfcfe93d535507a7f968),
  [`a2e59dfdd`](https://github.com/Urigo/graphql-mesh/commit/a2e59dfdd70b8a7bc0e9d658ff1a53029757eaa2),
  [`991373717`](https://github.com/Urigo/graphql-mesh/commit/99137371708b7fe12b32dfcfe93d535507a7f968),
  [`a2e59dfdd`](https://github.com/Urigo/graphql-mesh/commit/a2e59dfdd70b8a7bc0e9d658ff1a53029757eaa2),
  [`991373717`](https://github.com/Urigo/graphql-mesh/commit/99137371708b7fe12b32dfcfe93d535507a7f968),
  [`a2e59dfdd`](https://github.com/Urigo/graphql-mesh/commit/a2e59dfdd70b8a7bc0e9d658ff1a53029757eaa2),
  [`a2e59dfdd`](https://github.com/Urigo/graphql-mesh/commit/a2e59dfdd70b8a7bc0e9d658ff1a53029757eaa2)]:
  - @graphql-mesh/cross-helpers@0.2.2
  - @graphql-mesh/store@0.8.28
  - @graphql-mesh/string-interpolation@0.3.1
  - @graphql-mesh/types@0.78.8
  - @graphql-mesh/utils@0.37.9
  - @omnigraph/json-schema@0.26.2
  - json-machete@0.11.2

## 0.31.1

### Patch Changes

- [#4263](https://github.com/Urigo/graphql-mesh/pull/4263)
  [`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@8.9.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.9.1)
    (was `8.9.0`, in `dependencies`)

- Updated dependencies
  [[`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73),
  [`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73),
  [`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73),
  [`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73),
  [`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73),
  [`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73),
  [`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73)]:
  - @graphql-mesh/cross-helpers@0.2.1
  - @graphql-mesh/store@0.8.27
  - @graphql-mesh/types@0.78.7
  - @graphql-mesh/utils@0.37.8
  - @omnigraph/json-schema@0.26.1
  - json-machete@0.11.1

## 0.31.0

### Minor Changes

- [#4247](https://github.com/Urigo/graphql-mesh/pull/4247)
  [`31fc25974`](https://github.com/Urigo/graphql-mesh/commit/31fc259744b77a6a649487562f59e97f2e08e3aa)
  Thanks [@ardatan](https://github.com/ardatan)! - Accept a code file for `operationHeaders`

  Now you can generate headers dynamically from the resolver data dynamically like below;

  ```yaml
  operationHeaders: ./myOperationHeaders.ts
  ```

  And in `myOperationHeaders.ts`

  ```ts filename="myOperationHeaders.ts"
  export default function myOperationHeaders({ context }: ResolverData) {
    const someToken = context.request.headers.get('some-token')
    const anotherToken = await someLogicThatReturnsAnotherToken(someToken)
    return {
      'x-bar-token': anotherToken
    }
  }
  ```

### Patch Changes

- Updated dependencies
  [[`be784e653`](https://github.com/Urigo/graphql-mesh/commit/be784e6533f0c66774d1251382082f0a426e0978),
  [`be784e653`](https://github.com/Urigo/graphql-mesh/commit/be784e6533f0c66774d1251382082f0a426e0978),
  [`31fc25974`](https://github.com/Urigo/graphql-mesh/commit/31fc259744b77a6a649487562f59e97f2e08e3aa)]:
  - @omnigraph/json-schema@0.26.0

## 0.30.7

### Patch Changes

- Updated dependencies
  [[`755d3d487`](https://github.com/Urigo/graphql-mesh/commit/755d3d487c3069664a96e71732fa25aa2d161b1b),
  [`669abf58f`](https://github.com/Urigo/graphql-mesh/commit/669abf58f86faf5f9d678cf9ad103143488960d6)]:
  - @omnigraph/json-schema@0.25.0
  - json-machete@0.11.0

## 0.30.6

### Patch Changes

- Updated dependencies
  [[`78552ab23`](https://github.com/Urigo/graphql-mesh/commit/78552ab2387450dfa406fa6d5f49ae6f46b0c410),
  [`12430d907`](https://github.com/Urigo/graphql-mesh/commit/12430d907ead31fdd5eda532f8087f392a155834),
  [`02c018249`](https://github.com/Urigo/graphql-mesh/commit/02c0182498e60c78bee5c44c42dc897a739e8f18),
  [`f95036a33`](https://github.com/Urigo/graphql-mesh/commit/f95036a3360bd76d9f4b9e2725f4d344343fe41b),
  [`12430d907`](https://github.com/Urigo/graphql-mesh/commit/12430d907ead31fdd5eda532f8087f392a155834),
  [`961e07113`](https://github.com/Urigo/graphql-mesh/commit/961e07113161a54823644a1fecb39e2b5066544e)]:
  - @omnigraph/json-schema@0.24.6
  - json-machete@0.10.6
  - @graphql-mesh/utils@0.37.7
  - @graphql-mesh/types@0.78.6
  - @graphql-mesh/store@0.8.26

## 0.30.5

### Patch Changes

- c88a34d82: Now you can configure JSON Schema handler how to stringify query parameters;

  ```yaml
  queryStringOptions:
    indices: false
    arrayFormat: brackets
  ```

  Check out the configuration schema to see the options;
  https://github.com/Urigo/graphql-mesh/blob/master/packages/handlers/json-schema/yaml-config.graphql#L25

- Updated dependencies [c88a34d82]
  - @omnigraph/json-schema@0.24.5
  - @graphql-mesh/types@0.78.5
  - @graphql-mesh/store@0.8.25
  - @graphql-mesh/utils@0.37.6
  - json-machete@0.10.5

## 0.30.4

### Patch Changes

- Updated dependencies [30d046724]
  - @graphql-mesh/utils@0.37.5
  - json-machete@0.10.4
  - @omnigraph/json-schema@0.24.4
  - @graphql-mesh/store@0.8.24
  - @graphql-mesh/types@0.78.4

## 0.30.3

### Patch Changes

- Updated dependencies [738e2f378]
  - @omnigraph/json-schema@0.24.3
  - @graphql-mesh/types@0.78.3
  - @graphql-mesh/store@0.8.23
  - @graphql-mesh/utils@0.37.4
  - json-machete@0.10.3

## 0.30.2

### Patch Changes

- Updated dependencies [bad0f40ab]
- Updated dependencies [a2ef35c35]
  - @omnigraph/json-schema@0.24.2
  - json-machete@0.10.2
  - @graphql-mesh/types@0.78.2
  - @graphql-mesh/utils@0.37.3
  - @graphql-mesh/store@0.8.22

## 0.30.1

### Patch Changes

- Updated dependencies [2e89d814b]
  - @graphql-mesh/store@0.8.21
  - @graphql-mesh/types@0.78.1
  - @omnigraph/json-schema@0.24.1
  - @graphql-mesh/utils@0.37.2
  - json-machete@0.10.1

## 0.30.0

### Minor Changes

- eade5bb9f: **New `noDeduplication` flag**

  By default, JSON Schema handler tries to deduplicate similar JSON Schema types;

  Let's say we have the following JSON Schema;

  ```json
  {
    "definitions": {
      "Book": {
        "type": "object",
        "title": "Book",
        "properties": {
          "title": {
            "type": "string"
          },
          "author": {
            "type": "string"
          },
          "price": {
            "type": "number"
          },
          "similarBooks": {
            "type": "array",
            "items": {
              "$ref": "#/definitions/SimilarBook"
            }
          }
        }
      },
      "SimilarBook": {
        "type": "object",
        "title": "Book",
        "properties": {
          "title": {
            "type": "string"
          },
          "author": {
            "type": "string"
          },
          "price": {
            "type": "number"
          },
          "similarBooks": {
            "type": "array",
            "items": {
              "$ref": "#/definitions/SimilarBook"
            }
          }
        }
      }
    }
  }
  ```

  And the result will be the following by default;

  ```graphql
  type Book {
    title: String
    author: String
    price: Float
    similarBooks: [Book]
  }
  ```

  But if you set this flag true, it will not deduplicate similar JSON Schema types;

  ```graphql
  type Book {
    title: String
    author: String
    price: Float
    similarBooks: [SimilarBook]
  }

  type SimilarBook {
    title: String
    author: String
    price: Float
    similarBooks: [SimilarBook]
  }
  ```

### Patch Changes

- Updated dependencies [eade5bb9f]
- Updated dependencies [6e6fd4ab7]
- Updated dependencies [bcd9355ee]
  - json-machete@0.10.0
  - @omnigraph/json-schema@0.24.0
  - @graphql-mesh/utils@0.37.1
  - @graphql-mesh/types@0.78.0
  - @graphql-mesh/store@0.8.20

## 0.29.2

### Patch Changes

- Updated dependencies [66f5d0189]
- Updated dependencies [0401c7617]
  - @graphql-mesh/types@0.77.1
  - @graphql-mesh/cross-helpers@0.2.0
  - @omnigraph/json-schema@0.23.0
  - @graphql-mesh/utils@0.37.0
  - @graphql-mesh/store@0.8.19
  - json-machete@0.9.2

## 0.29.1

### Patch Changes

- Updated dependencies [b69746d2c]
- Updated dependencies [12e1e5d72]
- Updated dependencies [12e1e5d72]
- Updated dependencies [12e1e5d72]
- Updated dependencies [12e1e5d72]
  - @omnigraph/json-schema@0.22.0
  - @graphql-mesh/cross-helpers@0.1.7
  - @graphql-mesh/types@0.77.0
  - json-machete@0.9.1
  - @graphql-mesh/store@0.8.18
  - @graphql-mesh/utils@0.36.1

## 0.29.0

### Minor Changes

- a0950ac6f: Breaking Change:
  - Now you can set a global `customFetch` instead of setting `customFetch` individually for each
    handler. `customFetch` configuration field for each handler will no longer work. And also
    `customFetch` needs to be the path of the code file that exports the function as `default`.
    `moduleName#exportName` is not supported for now.

  - While programmatically creating the handlers, now you also need `fetchFn` to be passed to the
    constructor;

  ```ts
  new GraphQLHandler({
    ...,
    fetchFn: myFetchFn,
  })
  ```

  - `readFileOrUrl`'s second `config` parameter is now required. Also this second parameter should
    take an object with `cwd`, `importFn`, `fetch` and `logger`. You can see the diff of handler's
    codes as an example.

### Patch Changes

- Updated dependencies [19d06f6c9]
- Updated dependencies [19d06f6c9]
- Updated dependencies [a0950ac6f]
  - @graphql-mesh/utils@0.36.0
  - json-machete@0.9.0
  - @omnigraph/json-schema@0.21.0
  - @graphql-mesh/types@0.76.0
  - @graphql-mesh/store@0.8.17

## 0.28.19

### Patch Changes

- Updated dependencies [d4754ad08]
- Updated dependencies [2df026e90]
  - @graphql-mesh/types@0.75.0
  - @omnigraph/json-schema@0.20.7
  - @graphql-mesh/store@0.8.16
  - @graphql-mesh/utils@0.35.7
  - json-machete@0.8.15

## 0.28.18

### Patch Changes

- Updated dependencies [ed9ba7f48]
  - @graphql-mesh/types@0.74.2
  - @graphql-mesh/utils@0.35.6
  - @omnigraph/json-schema@0.20.6
  - @graphql-mesh/store@0.8.15
  - json-machete@0.8.14

## 0.28.17

### Patch Changes

- Updated dependencies [41cfb46b4]
  - @graphql-mesh/utils@0.35.5
  - json-machete@0.8.13
  - @omnigraph/json-schema@0.20.5
  - @graphql-mesh/store@0.8.14
  - @graphql-mesh/types@0.74.1

## 0.28.16

### Patch Changes

- Updated dependencies [13b9b30f7]
  - @graphql-mesh/string-interpolation@0.3.0
  - @graphql-mesh/types@0.74.0
  - @omnigraph/json-schema@0.20.4
  - @graphql-mesh/utils@0.35.4
  - @graphql-mesh/store@0.8.13
  - json-machete@0.8.12

## 0.28.15

### Patch Changes

- Updated dependencies [9733f490c]
  - @graphql-mesh/utils@0.35.3
  - json-machete@0.8.11
  - @omnigraph/json-schema@0.20.3
  - @graphql-mesh/store@0.8.12
  - @graphql-mesh/types@0.73.3

## 0.28.14

### Patch Changes

- 3c0366d2c: - Support import.meta.env instead of process.env for browsers
  - Ponyfill `util.inspect` only if it is not Node env
- Updated dependencies [3c0366d2c]
- Updated dependencies [3c0366d2c]
  - @graphql-mesh/cross-helpers@0.1.6
  - json-machete@0.8.10
  - @omnigraph/json-schema@0.20.2
  - @graphql-mesh/utils@0.35.2
  - @graphql-mesh/store@0.8.11
  - @graphql-mesh/types@0.73.2

## 0.28.13

### Patch Changes

- Updated dependencies [abe9fcc41]
  - @graphql-mesh/utils@0.35.1
  - json-machete@0.8.9
  - @omnigraph/json-schema@0.20.1
  - @graphql-mesh/store@0.8.10
  - @graphql-mesh/types@0.73.1

## 0.28.12

### Patch Changes

- 974e703e2: Cleanup dependencies
- Updated dependencies [974e703e2]
- Updated dependencies [19a99c055]
- Updated dependencies [974e703e2]
- Updated dependencies [974e703e2]
- Updated dependencies [893d526ab]
- Updated dependencies [974e703e2]
  - json-machete@0.8.8
  - @omnigraph/json-schema@0.20.0
  - @graphql-mesh/store@0.8.9
  - @graphql-mesh/string-interpolation@0.2.0
  - @graphql-mesh/types@0.73.0
  - @graphql-mesh/utils@0.35.0

## 0.28.11

### Patch Changes

- Updated dependencies [43eb3d2c2]
  - @graphql-mesh/utils@0.34.10
  - json-machete@0.8.7
  - @omnigraph/json-schema@0.19.8
  - @graphql-mesh/store@0.8.8
  - @graphql-mesh/types@0.72.5

## 0.28.10

### Patch Changes

- Updated dependencies [55ad5ea44]
  - @graphql-mesh/utils@0.34.9
  - json-machete@0.8.6
  - @graphql-mesh/store@0.8.7
  - @omnigraph/json-schema@0.19.7
  - @graphql-mesh/types@0.72.4

## 0.28.9

### Patch Changes

- Updated dependencies [31efa964e]
  - @graphql-mesh/utils@0.34.8
  - json-machete@0.8.5
  - @omnigraph/json-schema@0.19.6
  - @graphql-mesh/store@0.8.6
  - @graphql-mesh/types@0.72.3

## 0.28.8

### Patch Changes

- Updated dependencies [66b9b3ddc]
  - @graphql-mesh/store@0.8.5
  - json-machete@0.8.4
  - @graphql-mesh/utils@0.34.7
  - @graphql-mesh/types@0.72.2
  - @omnigraph/json-schema@0.19.5

## 0.28.7

### Patch Changes

- Updated dependencies [b9beacca2]
  - json-machete@0.8.3
  - @omnigraph/json-schema@0.19.4
  - @graphql-mesh/utils@0.34.6
  - @graphql-mesh/store@0.8.4
  - @graphql-mesh/types@0.72.1

## 0.28.6

### Patch Changes

- Updated dependencies [fa2542468]
  - @graphql-mesh/types@0.72.0
  - @omnigraph/json-schema@0.19.3
  - @graphql-mesh/store@0.8.3
  - @graphql-mesh/utils@0.34.5
  - json-machete@0.8.2

## 0.28.5

### Patch Changes

- Updated dependencies [ddbbec8a8]
  - @graphql-mesh/utils@0.34.4
  - json-machete@0.8.1
  - @omnigraph/json-schema@0.19.2
  - @graphql-mesh/store@0.8.2
  - @graphql-mesh/types@0.71.4

## 0.28.4

### Patch Changes

- Updated dependencies [2e9addd80]
- Updated dependencies [2e9addd80]
  - json-machete@0.8.0
  - @omnigraph/json-schema@0.19.1
  - @graphql-mesh/utils@0.34.3
  - @graphql-mesh/store@0.8.1
  - @graphql-mesh/types@0.71.3

## 0.28.3

### Patch Changes

- Updated dependencies [2f395a4b2]
  - @omnigraph/json-schema@0.19.0

## 0.28.2

### Patch Changes

- Updated dependencies [8c8b304e5]
  - @graphql-mesh/store@0.8.0
  - @graphql-mesh/types@0.71.2
  - @omnigraph/json-schema@0.18.2
  - @graphql-mesh/utils@0.34.2
  - json-machete@0.7.15

## 0.28.1

### Patch Changes

- 7856f92d3: Bump all packages
- Updated dependencies [7856f92d3]
  - json-machete@0.7.14
  - @omnigraph/json-schema@0.18.1
  - @graphql-mesh/store@0.7.8
  - @graphql-mesh/types@0.71.1
  - @graphql-mesh/utils@0.34.1

## 0.28.0

### Minor Changes

- 331b62637: feat(json-schema): provide different response schemas for different http status codes

### Patch Changes

- Updated dependencies [331b62637]
- Updated dependencies [331b62637]
- Updated dependencies [f963b57ce]
- Updated dependencies [0644f31f2]
- Updated dependencies [331b62637]
- Updated dependencies [331b62637]
- Updated dependencies [331b62637]
- Updated dependencies [331b62637]
- Updated dependencies [331b62637]
  - json-machete@0.7.13
  - @omnigraph/json-schema@0.18.0
  - @graphql-mesh/types@0.71.0
  - @graphql-mesh/utils@0.34.0
  - @graphql-mesh/store@0.7.7

## 0.27.8

### Patch Changes

- json-machete@0.7.12
- @graphql-mesh/store@0.7.6
- @graphql-mesh/utils@0.33.6
- @omnigraph/json-schema@0.17.26
- @graphql-mesh/types@0.70.6

## 0.27.7

### Patch Changes

- Updated dependencies [decbe5fbb]
  - @graphql-mesh/store@0.7.5
  - @graphql-mesh/types@0.70.5
  - @omnigraph/json-schema@0.17.25
  - @graphql-mesh/utils@0.33.5
  - json-machete@0.7.11

## 0.27.6

### Patch Changes

- 35a55e841: Bump GraphQL Tools packages
- Updated dependencies [35a55e841]
  - json-machete@0.7.10
  - @omnigraph/json-schema@0.17.24
  - @graphql-mesh/store@0.7.4
  - @graphql-mesh/types@0.70.4
  - @graphql-mesh/utils@0.33.4

## 0.27.5

### Patch Changes

- Updated dependencies [4fa959de3]
  - @graphql-mesh/store@0.7.3
  - @graphql-mesh/types@0.70.3
  - @omnigraph/json-schema@0.17.23
  - @graphql-mesh/utils@0.33.3
  - json-machete@0.7.9

## 0.27.4

### Patch Changes

- Updated dependencies [d64c74b75]
  - json-machete@0.7.8
  - @omnigraph/json-schema@0.17.22

## 0.27.3

### Patch Changes

- Updated dependencies [b02f5b008]
- Updated dependencies [114629e47]
  - @graphql-mesh/types@0.70.2
  - json-machete@0.7.7
  - @omnigraph/json-schema@0.17.21
  - @graphql-mesh/store@0.7.2
  - @graphql-mesh/utils@0.33.2

## 0.27.2

### Patch Changes

- Updated dependencies [26e69dbe9]
  - @omnigraph/json-schema@0.17.20

## 0.27.1

### Patch Changes

- 2d5c6c72a: add Git repository link in package.json
- Updated dependencies [2d5c6c72a]
  - json-machete@0.7.6
  - @omnigraph/json-schema@0.17.19
  - @graphql-mesh/store@0.7.1
  - @graphql-mesh/types@0.70.1
  - @graphql-mesh/utils@0.33.1

## 0.27.0

### Minor Changes

- d567be7b5: feat(json-schema): support bundles from different sources

### Patch Changes

- Updated dependencies [d567be7b5]
- Updated dependencies [d567be7b5]
  - @graphql-mesh/types@0.70.0
  - @graphql-mesh/utils@0.33.0
  - @graphql-mesh/store@0.7.0
  - @omnigraph/json-schema@0.17.18
  - json-machete@0.7.5

## 0.26.9

### Patch Changes

- Updated dependencies [f30dba61e]
  - @graphql-mesh/types@0.69.0
  - @omnigraph/json-schema@0.17.17
  - @graphql-mesh/store@0.6.2
  - @graphql-mesh/utils@0.32.2
  - json-machete@0.7.4

## 0.26.8

### Patch Changes

- Updated dependencies [c53203723]
  - json-machete@0.7.3
  - @omnigraph/json-schema@0.17.16

## 0.26.7

### Patch Changes

- Updated dependencies [c6f0314ac]
  - json-machete@0.7.2
  - @omnigraph/json-schema@0.17.15

## 0.26.6

### Patch Changes

- Updated dependencies [be61de529]
  - @graphql-mesh/types@0.68.3
  - @omnigraph/json-schema@0.17.14
  - @graphql-mesh/store@0.6.1
  - @graphql-mesh/utils@0.32.1
  - json-machete@0.7.1

## 0.26.5

### Patch Changes

- Updated dependencies [b1a6df928]
- Updated dependencies [67fb11706]
  - @graphql-mesh/types@0.68.2
  - json-machete@0.7.0
  - @graphql-mesh/store@0.6.0
  - @graphql-mesh/utils@0.32.0
  - @omnigraph/json-schema@0.17.13

## 0.26.4

### Patch Changes

- Updated dependencies [b2c537c2a]
  - @graphql-mesh/store@0.5.0
  - @graphql-mesh/utils@0.31.0
  - @graphql-mesh/types@0.68.1
  - json-machete@0.6.1
  - @omnigraph/json-schema@0.17.12

## 0.26.3

### Patch Changes

- Updated dependencies [b45dac0c0]
- Updated dependencies [b45dac0c0]
  - json-machete@0.6.0
  - @omnigraph/json-schema@0.17.11

## 0.26.2

### Patch Changes

- Updated dependencies [6c318b91a]
  - @graphql-mesh/types@0.68.0
  - @omnigraph/json-schema@0.17.10
  - @graphql-mesh/store@0.4.2
  - @graphql-mesh/utils@0.30.2
  - json-machete@0.5.20

## 0.26.1

### Patch Changes

- Updated dependencies [4c7b90a87]
  - @graphql-mesh/store@0.4.1
  - @graphql-mesh/types@0.67.1
  - @omnigraph/json-schema@0.17.9
  - @graphql-mesh/utils@0.30.1
  - json-machete@0.5.19

## 0.26.0

### Minor Changes

- 01bac6bb5: enhance: reduce memory consumption

### Patch Changes

- 01bac6bb5: fix - align graphql-tools versions
- Updated dependencies [01bac6bb5]
- Updated dependencies [01bac6bb5]
  - @omnigraph/json-schema@0.17.8
  - @graphql-mesh/store@0.4.0
  - @graphql-mesh/types@0.67.0
  - @graphql-mesh/utils@0.30.0
  - json-machete@0.5.18

## 0.25.7

### Patch Changes

- Updated dependencies [268db0462]
  - @graphql-mesh/utils@0.29.0
  - json-machete@0.5.17
  - @omnigraph/json-schema@0.17.7
  - @graphql-mesh/store@0.3.29
  - @graphql-mesh/types@0.66.6

## 0.25.6

### Patch Changes

- 2ffb1f287: fix: json schema reference
- Updated dependencies [2ffb1f287]
  - @graphql-mesh/types@0.66.5
  - @omnigraph/json-schema@0.17.6
  - @graphql-mesh/store@0.3.28
  - @graphql-mesh/utils@0.28.5
  - json-machete@0.5.16

## 0.25.5

### Patch Changes

- Updated dependencies [6d2d46480]
  - @graphql-mesh/types@0.66.4
  - @omnigraph/json-schema@0.17.5
  - @graphql-mesh/store@0.3.27
  - @graphql-mesh/utils@0.28.4
  - json-machete@0.5.15

## 0.25.4

### Patch Changes

- f11d8b9c8: fix: add implicit dependencies
- Updated dependencies [f11d8b9c8]
  - @omnigraph/json-schema@0.17.4
  - @graphql-mesh/store@0.3.26
  - @graphql-mesh/types@0.66.3
  - @graphql-mesh/utils@0.28.3
  - json-machete@0.5.14

## 0.25.3

### Patch Changes

- Updated dependencies [fb876e99c]
  - @graphql-mesh/types@0.66.2
  - @graphql-mesh/utils@0.28.2
  - @omnigraph/json-schema@0.17.3
  - json-machete@0.5.13
  - @graphql-mesh/store@0.3.25

## 0.25.2

### Patch Changes

- Updated dependencies [98ff961ff]
  - @graphql-mesh/types@0.66.1
  - @omnigraph/json-schema@0.17.2
  - @graphql-mesh/utils@0.28.1
  - json-machete@0.5.12
  - @graphql-mesh/store@0.3.24

## 0.25.1

### Patch Changes

- b481fbc39: enhance: add tslib to dependencies to reduce bundle size
- Updated dependencies [6f07de8fe]
- Updated dependencies [6f07de8fe]
- Updated dependencies [b481fbc39]
  - @graphql-mesh/types@0.66.0
  - @graphql-mesh/utils@0.28.0
  - @omnigraph/json-schema@0.17.1
  - json-machete@0.5.11
  - @graphql-mesh/store@0.3.23

## 0.25.0

### Minor Changes

- 21de17a3d: feat(json-schema): ability to provide additional request body with requestBaseBody in
  the config

### Patch Changes

- Updated dependencies [21de17a3d]
- Updated dependencies [3f4bb09a9]
  - @omnigraph/json-schema@0.17.0
  - @graphql-mesh/types@0.65.0
  - @graphql-mesh/utils@0.27.9
  - json-machete@0.5.10
  - @graphql-mesh/store@0.3.22

## 0.24.16

### Patch Changes

- Updated dependencies [8b8eb5158]
- Updated dependencies [8b8eb5158]
  - @graphql-mesh/types@0.64.2
  - @omnigraph/json-schema@0.16.2
  - @graphql-mesh/utils@0.27.8
  - json-machete@0.5.9
  - @graphql-mesh/store@0.3.21

## 0.24.15

### Patch Changes

- Updated dependencies [ca6bb5ff3]
- Updated dependencies [ca6bb5ff3]
  - json-machete@0.5.8
  - @graphql-mesh/utils@0.27.7
  - @omnigraph/json-schema@0.16.1
  - @graphql-mesh/store@0.3.20
  - @graphql-mesh/types@0.64.1

## 0.24.14

### Patch Changes

- Updated dependencies [275f82b53]
  - @omnigraph/json-schema@0.16.0

## 0.24.13

### Patch Changes

- Updated dependencies [c84d9e95e]
  - @omnigraph/json-schema@0.15.1

## 0.24.12

### Patch Changes

- Updated dependencies [12256ec58]
- Updated dependencies [08b250e04]
- Updated dependencies [e3f941db5]
  - @omnigraph/json-schema@0.15.0
  - @graphql-mesh/types@0.64.0
  - @graphql-mesh/utils@0.27.6
  - json-machete@0.5.7
  - @graphql-mesh/store@0.3.19

## 0.24.11

### Patch Changes

- 1815865c3: fix: bump fixed graphql-tools
- Updated dependencies [1815865c3]
  - @omnigraph/json-schema@0.14.3
  - @graphql-mesh/store@0.3.18
  - @graphql-mesh/types@0.63.1
  - @graphql-mesh/utils@0.27.5
  - json-machete@0.5.6

## 0.24.10

### Patch Changes

- Updated dependencies [b6eca9baa]
- Updated dependencies [b6eca9baa]
  - @graphql-mesh/types@0.63.0
  - @omnigraph/json-schema@0.14.2
  - @graphql-mesh/utils@0.27.4
  - json-machete@0.5.5
  - @graphql-mesh/store@0.3.17

## 0.24.9

### Patch Changes

- Updated dependencies [0d43ecf19]
  - @graphql-mesh/types@0.62.2
  - @omnigraph/json-schema@0.14.1
  - @graphql-mesh/utils@0.27.3
  - json-machete@0.5.4
  - @graphql-mesh/store@0.3.16

## 0.24.8

### Patch Changes

- Updated dependencies [c71b29004]
- Updated dependencies [15e1f68c5]
- Updated dependencies [447bc3697]
  - @graphql-mesh/utils@0.27.2
  - @omnigraph/json-schema@0.14.0
  - @graphql-mesh/types@0.62.1
  - json-machete@0.5.3
  - @graphql-mesh/store@0.3.15

## 0.24.7

### Patch Changes

- Updated dependencies [240ec7b38]
- Updated dependencies [fcbd12a35]
- Updated dependencies [3a21004c9]
  - @graphql-mesh/types@0.62.0
  - @graphql-mesh/utils@0.27.1
  - @omnigraph/json-schema@0.13.6
  - json-machete@0.5.2
  - @graphql-mesh/store@0.3.14

## 0.24.6

### Patch Changes

- Updated dependencies [05ec30255]
  - @omnigraph/json-schema@0.13.5

## 0.24.5

### Patch Changes

- Updated dependencies [1c8827604]
  - json-machete@0.5.1
  - @omnigraph/json-schema@0.13.4

## 0.24.4

### Patch Changes

- Updated dependencies [49e9ca808]
- Updated dependencies [49e9ca808]
  - json-machete@0.5.0
  - @omnigraph/json-schema@0.13.3

## 0.24.3

### Patch Changes

- Updated dependencies [900a01355]
  - @graphql-mesh/utils@0.27.0
  - json-machete@0.4.3
  - @omnigraph/json-schema@0.13.2
  - @graphql-mesh/store@0.3.13

## 0.24.2

### Patch Changes

- Updated dependencies [66ca1a366]
  - @graphql-mesh/types@0.61.0
  - @omnigraph/json-schema@0.13.1
  - @graphql-mesh/utils@0.26.4
  - json-machete@0.4.2
  - @graphql-mesh/store@0.3.12

## 0.24.1

### Patch Changes

- Updated dependencies [a79268b3a]
- Updated dependencies [a79268b3a]
- Updated dependencies [a79268b3a]
  - @graphql-mesh/types@0.60.0
  - @omnigraph/json-schema@0.13.0
  - @graphql-mesh/utils@0.26.3
  - json-machete@0.4.1
  - @graphql-mesh/store@0.3.11

## 0.24.0

### Minor Changes

- 020431bdc: feat(json-schema/openapi/raml): respect error status codes

### Patch Changes

- Updated dependencies [020431bdc]
- Updated dependencies [020431bdc]
- Updated dependencies [020431bdc]
- Updated dependencies [020431bdc]
  - json-machete@0.4.0
  - @omnigraph/json-schema@0.12.0
  - @graphql-mesh/types@0.59.0
  - @graphql-mesh/utils@0.26.2
  - @graphql-mesh/store@0.3.10

## 0.23.5

### Patch Changes

- Updated dependencies [113091148]
- Updated dependencies [6bb4cf673]
- Updated dependencies [6bb4cf673]
  - @graphql-mesh/utils@0.26.1
  - @omnigraph/json-schema@0.11.2
  - @graphql-mesh/types@0.58.0
  - json-machete@0.3.7
  - @graphql-mesh/store@0.3.9

## 0.23.4

### Patch Changes

- Updated dependencies [92d687133]
- Updated dependencies [92d687133]
- Updated dependencies [92d687133]
  - @omnigraph/json-schema@0.11.1
  - json-machete@0.3.6

## 0.23.3

### Patch Changes

- Updated dependencies [b69233517]
  - @omnigraph/json-schema@0.11.0

## 0.23.2

### Patch Changes

- Updated dependencies [6d76179e4]
  - @omnigraph/json-schema@0.10.0

## 0.23.1

### Patch Changes

- Updated dependencies [e30494c95]
  - @omnigraph/json-schema@0.9.0

## 0.23.0

### Minor Changes

- 1ab0aebbc: feat(json-schema): better error handling

### Patch Changes

- Updated dependencies [8e52fd06a]
- Updated dependencies [1ab0aebbc]
- Updated dependencies [56e2257fa]
- Updated dependencies [56e2257fa]
  - json-machete@0.3.5
  - @omnigraph/json-schema@0.8.0
  - @graphql-mesh/types@0.57.2
  - @graphql-mesh/utils@0.26.0
  - @graphql-mesh/store@0.3.8

## 0.22.15

### Patch Changes

- Updated dependencies [2b876f2b8]
  - @graphql-mesh/utils@0.25.0
  - json-machete@0.3.4
  - @omnigraph/json-schema@0.7.4
  - @graphql-mesh/store@0.3.7

## 0.22.14

### Patch Changes

- Updated dependencies [d907351c5]
- Updated dependencies [80eb8e92b]
- Updated dependencies [d907351c5]
- Updated dependencies [d907351c5]
  - json-machete@0.3.3
  - @omnigraph/json-schema@0.7.3
  - @graphql-mesh/types@0.57.1
  - @graphql-mesh/utils@0.24.2
  - @graphql-mesh/store@0.3.6

## 0.22.13

### Patch Changes

- Updated dependencies [4fe346123]
  - @omnigraph/json-schema@0.7.2

## 0.22.12

### Patch Changes

- Updated dependencies [26d685f2a]
  - @graphql-mesh/utils@0.24.1
  - json-machete@0.3.2
  - @omnigraph/json-schema@0.7.1
  - @graphql-mesh/store@0.3.5

## 0.22.11

### Patch Changes

- Updated dependencies [baf004f78]
- Updated dependencies [cfca98d34]
  - @omnigraph/json-schema@0.7.0
  - @graphql-mesh/types@0.57.0
  - @graphql-mesh/utils@0.24.0
  - json-machete@0.3.1
  - @graphql-mesh/store@0.3.4

## 0.22.10

### Patch Changes

- Updated dependencies [5666484d6]
  - json-machete@0.3.0
  - @omnigraph/json-schema@0.6.0
  - @graphql-mesh/utils@0.23.0
  - @graphql-mesh/store@0.3.3

## 0.22.9

### Patch Changes

- Updated dependencies [6c216c309]
- Updated dependencies [6c216c309]
- Updated dependencies [8d233db89]
- Updated dependencies [6c216c309]
  - @omnigraph/json-schema@0.5.1
  - @graphql-mesh/utils@0.22.2
  - json-machete@0.2.1
  - @graphql-mesh/store@0.3.2

## 0.22.8

### Patch Changes

- Updated dependencies [c22eb1b5e]
- Updated dependencies [e8cc53f11]
  - @graphql-mesh/utils@0.22.1
  - json-machete@0.2.0
  - @omnigraph/json-schema@0.5.0
  - @graphql-mesh/store@0.3.1

## 0.22.7

### Patch Changes

- Updated dependencies [f40b0d42c]
- Updated dependencies [f40b0d42c]
- Updated dependencies [ec0d1d639]
- Updated dependencies [ec0d1d639]
- Updated dependencies [1cc0acb9a]
  - json-machete@0.1.0
  - @omnigraph/json-schema@0.4.0
  - @graphql-mesh/store@0.3.0
  - @graphql-mesh/types@0.56.0
  - @graphql-mesh/utils@0.22.0

## 0.22.6

### Patch Changes

- Updated dependencies [3bded2bad]
- Updated dependencies [3bded2bad]
  - @omnigraph/json-schema@0.3.5
  - json-machete@0.0.27

## 0.22.5

### Patch Changes

- 8de12b4d8: fix(json-machete): dereference imported json files correctly
- Updated dependencies [8de12b4d8]
  - json-machete@0.0.26
  - @omnigraph/json-schema@0.3.4

## 0.22.4

### Patch Changes

- 27c26392d: bump versions
- Updated dependencies [27c26392d]
- Updated dependencies [1b332487c]
  - json-machete@0.0.25
  - @omnigraph/json-schema@0.3.3
  - @graphql-mesh/types@0.55.0
  - @graphql-mesh/utils@0.21.1
  - @graphql-mesh/store@0.2.3

## 0.22.3

### Patch Changes

- Updated dependencies [875d0e48d]
  - @graphql-mesh/utils@0.21.0
  - json-machete@0.0.24
  - @omnigraph/json-schema@0.3.2
  - @graphql-mesh/store@0.2.2

## 0.22.2

### Patch Changes

- Updated dependencies [761b16ed9]
  - @graphql-mesh/types@0.54.1
  - @omnigraph/json-schema@0.3.1
  - @graphql-mesh/utils@0.20.1
  - json-machete@0.0.23
  - @graphql-mesh/store@0.2.1

## 0.22.1

### Patch Changes

- Updated dependencies [b7241ebb6]
  - @omnigraph/json-schema@0.3.0

## 0.22.0

### Minor Changes

- 09f81dd74: GraphQL v16 compatibility
- 09f81dd74: GraphQL v16 compability

### Patch Changes

- Updated dependencies [c4d8be6f4]
- Updated dependencies [09f81dd74]
- Updated dependencies [267573a16]
- Updated dependencies [09f81dd74]
  - @omnigraph/json-schema@0.2.0
  - @graphql-mesh/store@0.2.0
  - @graphql-mesh/types@0.54.0
  - @graphql-mesh/utils@0.20.0
  - json-machete@0.0.22

## 0.21.7

### Patch Changes

- Updated dependencies [592afa2b9]
  - @omnigraph/json-schema@0.1.7

## 0.21.6

### Patch Changes

- Updated dependencies [0a1756f9c]
  - @omnigraph/json-schema@0.1.6

## 0.21.5

### Patch Changes

- Updated dependencies [0dc08e5cc]
  - @graphql-mesh/utils@0.19.0
  - json-machete@0.0.21
  - @omnigraph/json-schema@0.1.5
  - @graphql-mesh/store@0.1.19

## 0.21.4

### Patch Changes

- Updated dependencies [ac95631ea]
  - json-machete@0.0.20
  - @omnigraph/json-schema@0.1.4

## 0.21.3

### Patch Changes

- Updated dependencies [932ce6063]
  - @omnigraph/json-schema@0.1.3

## 0.21.2

### Patch Changes

- Updated dependencies [47c4fb402]
  - @omnigraph/json-schema@0.1.2

## 0.21.1

### Patch Changes

- Updated dependencies [963e064f0]
  - @omnigraph/json-schema@0.1.1

## 0.21.0

### Minor Changes

- 6f57be0c1: feat(json-schema): expose GraphQL Tools loader compatible with loadSchema

### Patch Changes

- Updated dependencies [6f57be0c1]
  - @graphql-mesh/types@0.53.0
  - @omnigraph/json-schema@0.1.0
  - @graphql-mesh/utils@0.18.1
  - json-machete@0.0.19
  - @graphql-mesh/store@0.1.18

## 0.20.0

### Minor Changes

- 811960cdc: feat(runtime): use factory functions for debug messages

### Patch Changes

- Updated dependencies [4ec7a14ba]
- Updated dependencies [811960cdc]
- Updated dependencies [6f5ffe766]
  - @graphql-mesh/utils@0.18.0
  - @graphql-mesh/types@0.52.0
  - json-machete@0.0.18
  - @graphql-mesh/store@0.1.17

## 0.19.6

### Patch Changes

- Updated dependencies [256abf5f7]
  - @graphql-mesh/types@0.51.0
  - @graphql-mesh/utils@0.17.2
  - json-machete@0.0.17
  - @graphql-mesh/store@0.1.16

## 0.19.5

### Patch Changes

- Updated dependencies [8c9b709ae]
  - @graphql-mesh/types@0.50.0
  - @graphql-mesh/utils@0.17.1
  - json-machete@0.0.16
  - @graphql-mesh/store@0.1.15

## 0.19.4

### Patch Changes

- Updated dependencies [7bd145769]
  - @graphql-mesh/utils@0.17.0
  - json-machete@0.0.15
  - @graphql-mesh/store@0.1.14

## 0.19.3

### Patch Changes

- 5920a760f: fix(json-schema): no need to have nonnull for input types

## 0.19.2

### Patch Changes

- 297e3bb66: fix(json-schema): no need to have nonnull for input types

## 0.19.1

### Patch Changes

- 472c5887b: enhance(readFileOrUrl): remove unnecessary caching
- Updated dependencies [472c5887b]
  - @graphql-mesh/utils@0.16.3
  - json-machete@0.0.14
  - @graphql-mesh/store@0.1.13

## 0.19.0

### Minor Changes

- f1d580ddb: feat(json-schema): correct scalar types for json schema sources

## 0.18.6

### Patch Changes

- 459e8fb4d: fix(json-schema): add missing oneOf directive definition if needed

## 0.18.5

### Patch Changes

- Updated dependencies [6ce43ddac]
  - @graphql-mesh/types@0.49.0
  - @graphql-mesh/utils@0.16.2
  - json-machete@0.0.13
  - @graphql-mesh/store@0.1.12

## 0.18.4

### Patch Changes

- Updated dependencies [46a4f7b73]
- Updated dependencies [aa804d043]
- Updated dependencies [67552c8f8]
  - @graphql-mesh/utils@0.16.1
  - @graphql-mesh/types@0.48.0
  - json-machete@0.0.12
  - @graphql-mesh/store@0.1.11

## 0.18.3

### Patch Changes

- Updated dependencies [9eff8a396]
  - @graphql-mesh/types@0.47.0
  - @graphql-mesh/utils@0.16.0
  - json-machete@0.0.11
  - @graphql-mesh/store@0.1.10

## 0.18.2

### Patch Changes

- 0c49591e5: fix(json-schema): ignore if there is a hidden field while resolving oneOf input type

## 0.18.1

### Patch Changes

- Updated dependencies [f4f30741d]
  - @graphql-mesh/utils@0.15.0
  - json-machete@0.0.10
  - @graphql-mesh/store@0.1.9

## 0.18.0

### Minor Changes

- d189b4034: feat(json-schema): handle non-latin or non-string values correctly

### Patch Changes

- Updated dependencies [4545fe72d]
- Updated dependencies [d189b4034]
- Updated dependencies [f23820ed0]
- Updated dependencies [06d688e70]
  - @graphql-mesh/types@0.46.0
  - @graphql-mesh/utils@0.14.0
  - json-machete@0.0.9
  - @graphql-mesh/store@0.1.8

## 0.17.7

### Patch Changes

- fc51c574d: Dependency updates
- Updated dependencies [fc51c574d]
  - @graphql-mesh/store@0.1.7
  - @graphql-mesh/types@0.45.2
  - @graphql-mesh/utils@0.13.7
  - json-machete@0.0.8

## 0.17.6

### Patch Changes

- Updated dependencies [1c2667489]
  - @graphql-mesh/types@0.45.1
  - @graphql-mesh/utils@0.13.6
  - json-machete@0.0.7
  - @graphql-mesh/store@0.1.6

## 0.17.5

### Patch Changes

- Updated dependencies [7080a2f1d]
  - @graphql-mesh/utils@0.13.5
  - json-machete@0.0.6
  - @graphql-mesh/store@0.1.5

## 0.17.4

### Patch Changes

- Updated dependencies [6266d1774]
- Updated dependencies [94606e7b9]
- Updated dependencies [2b8dae1cb]
- Updated dependencies [0c97b4b75]
  - @graphql-mesh/types@0.45.0
  - @graphql-mesh/utils@0.13.4
  - json-machete@0.0.5
  - @graphql-mesh/store@0.1.4

## 0.17.3

### Patch Changes

- Updated dependencies [25d10cc23]
  - @graphql-mesh/types@0.44.2
  - @graphql-mesh/utils@0.13.3
  - json-machete@0.0.4
  - @graphql-mesh/store@0.1.3

## 0.17.2

### Patch Changes

- Updated dependencies [49c8ceb38]
  - @graphql-mesh/types@0.44.1
  - @graphql-mesh/utils@0.13.2
  - json-machete@0.0.3
  - @graphql-mesh/store@0.1.2

## 0.17.1

### Patch Changes

- Updated dependencies [1ee417e3d]
  - @graphql-mesh/types@0.44.0
  - @graphql-mesh/utils@0.13.1
  - json-machete@0.0.2
  - @graphql-mesh/store@0.1.1

## 0.17.0

### Minor Changes

- 885ea439a: New MeshStore approach
- 885ea439a: feat(json-schema): Huge refactor

### Patch Changes

- a9ad7356f: fix(json-schema): support all HTTP methods in a correct way
- Updated dependencies [885ea439a]
- Updated dependencies [d8051f87d]
- Updated dependencies [d55f30c89]
- Updated dependencies [d8051f87d]
  - @graphql-mesh/store@0.1.0
  - @graphql-mesh/types@0.43.0
  - @graphql-mesh/utils@0.13.0
  - json-machete@0.0.1
