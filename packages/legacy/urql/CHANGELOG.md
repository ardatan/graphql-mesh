# @graphql-mesh/urql-exchange

## 0.110.0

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

- Updated dependencies
  [[`ba37943`](https://github.com/ardatan/graphql-mesh/commit/ba379435f3d5cf5fcaacde4ff97eccedf31806bd),
  [`f9b41bc`](https://github.com/ardatan/graphql-mesh/commit/f9b41bc23325f130e39244b1748ba4e7eecd2b4f),
  [`080bc57`](https://github.com/ardatan/graphql-mesh/commit/080bc575d7f964fb219a797f903e77783f90966d),
  [`080bc57`](https://github.com/ardatan/graphql-mesh/commit/080bc575d7f964fb219a797f903e77783f90966d)]:
  - @graphql-mesh/runtime@0.110.0

## 0.109.3

### Patch Changes

- [#9682](https://github.com/ardatan/graphql-mesh/pull/9682)
  [`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^12.0.4` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/12.0.4)
    (from `^12.0.3`, in `dependencies`)
- Updated dependencies
  [[`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248),
  [`f9cf22a`](https://github.com/ardatan/graphql-mesh/commit/f9cf22a61d52b5c9913df44781b376f657f7eebe)]:
  - @graphql-mesh/runtime@0.109.3

## 0.109.2

### Patch Changes

- [#9678](https://github.com/ardatan/graphql-mesh/pull/9678)
  [`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^12.0.3` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/12.0.3)
    (from `^11.2.2`, in `dependencies`)
- Updated dependencies
  [[`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c)]:
  - @graphql-mesh/runtime@0.109.2

## 0.109.1

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.109.1

## 0.109.0

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.109.0

## 0.108.0

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.108.0

## 0.107.1

### Patch Changes

- [#9586](https://github.com/ardatan/graphql-mesh/pull/9586)
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^11.2.2` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.2.2)
    (from `^11.2.0`, in `dependencies`)
- Updated dependencies
  [[`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08)]:
  - @graphql-mesh/runtime@0.107.1

## 0.107.0

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.107.0

## 0.106.40

### Patch Changes

- [#9465](https://github.com/ardatan/graphql-mesh/pull/9465)
  [`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9)
  Thanks [@zcag](https://github.com/zcag)! - dependencies updates:
  - Updated dependency
    [`@graphql-mesh/runtime@^0.106.39` ↗︎](https://www.npmjs.com/package/@graphql-mesh/runtime/v/0.106.39)
    (from `^0.106.38`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@^11.1.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.1.1)
    (from `^11.1.0`, in `dependencies`)

- [#9530](https://github.com/ardatan/graphql-mesh/pull/9530)
  [`6282a71`](https://github.com/ardatan/graphql-mesh/commit/6282a71a56fe3d640e8d84f3459ad2ad7ab1edad)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^11.1.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.1.1)
    (from `^11.1.0`, in `dependencies`)

- [#9547](https://github.com/ardatan/graphql-mesh/pull/9547)
  [`b28d9ec`](https://github.com/ardatan/graphql-mesh/commit/b28d9ec67ace89503fda762049b09111409b43bd)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^11.2.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.2.0)
    (from `^11.1.1`, in `dependencies`)
- Updated dependencies
  [[`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9),
  [`4c9c526`](https://github.com/ardatan/graphql-mesh/commit/4c9c52628b34cd3fa276366d5b7498e7d51fb4ed),
  [`6282a71`](https://github.com/ardatan/graphql-mesh/commit/6282a71a56fe3d640e8d84f3459ad2ad7ab1edad),
  [`b28d9ec`](https://github.com/ardatan/graphql-mesh/commit/b28d9ec67ace89503fda762049b09111409b43bd),
  [`1b0e3c4`](https://github.com/ardatan/graphql-mesh/commit/1b0e3c4dd5dcf46fa241f87322be368a9fba195a)]:
  - @graphql-mesh/runtime@0.106.40

## 0.106.39

### Patch Changes

- Updated dependencies
  [[`1da4b45`](https://github.com/ardatan/graphql-mesh/commit/1da4b4592fb8611c90004419a4362fefac51d63f),
  [`fa18e2d`](https://github.com/ardatan/graphql-mesh/commit/fa18e2dcb672c844274c6a0bef62a2f548402cfa)]:
  - @graphql-mesh/runtime@0.106.39

## 0.106.38

### Patch Changes

- [#9446](https://github.com/ardatan/graphql-mesh/pull/9446)
  [`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^11.1.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.1.0)
    (from `^11.0.1`, in `dependencies`)
- Updated dependencies
  [[`8c7b764`](https://github.com/ardatan/graphql-mesh/commit/8c7b764dbd84356244f6e84dc36b7a3c1fc37a71),
  [`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4)]:
  - @graphql-mesh/runtime@0.106.38

## 0.106.37

### Patch Changes

- [#9406](https://github.com/ardatan/graphql-mesh/pull/9406)
  [`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^11.0.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.0.1)
    (from `^11.0.0`, in `dependencies`)
- Updated dependencies
  [[`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5)]:
  - @graphql-mesh/runtime@0.106.37

## 0.106.36

### Patch Changes

- Updated dependencies
  [[`95a2d10`](https://github.com/ardatan/graphql-mesh/commit/95a2d10aa98bf5818debb7e1a21d493cea6dada2)]:
  - @graphql-mesh/runtime@0.106.36

## 0.106.35

### Patch Changes

- [#9360](https://github.com/ardatan/graphql-mesh/pull/9360)
  [`45bb6de`](https://github.com/ardatan/graphql-mesh/commit/45bb6dec17b81e9048945e4d3a3dd741a6f4824b)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`wonka@^6.3.6` ↗︎](https://www.npmjs.com/package/wonka/v/6.3.6) (from
    `^6.3.1`, in `dependencies`)
- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.35

## 0.106.34

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.34

## 0.106.33

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.33

## 0.106.32

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.32

## 0.106.31

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.31

## 0.106.30

### Patch Changes

- Updated dependencies
  [[`300aea0`](https://github.com/ardatan/graphql-mesh/commit/300aea0f32edb9da7a13562fbec35bf31fb40a91)]:
  - @graphql-mesh/runtime@0.106.30

## 0.106.29

### Patch Changes

- Updated dependencies
  [[`2c80833`](https://github.com/ardatan/graphql-mesh/commit/2c80833a1a11531aa37d35f9e64d9e97e1c6d728)]:
  - @graphql-mesh/runtime@0.106.29

## 0.106.28

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.28

## 0.106.27

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.27

## 0.106.26

### Patch Changes

- Updated dependencies
  [[`a442cbe`](https://github.com/ardatan/graphql-mesh/commit/a442cbe66898dcc5ddb2451e268176fa4cd97633)]:
  - @graphql-mesh/runtime@0.106.26

## 0.106.25

### Patch Changes

- Updated dependencies
  [[`bf58d6d`](https://github.com/ardatan/graphql-mesh/commit/bf58d6d710f653baf621680e7e86b463a658fd28),
  [`d213cd9`](https://github.com/ardatan/graphql-mesh/commit/d213cd912412c65602120243094795c9a1b5a28e)]:
  - @graphql-mesh/runtime@0.106.25

## 0.106.24

### Patch Changes

- Updated dependencies
  [[`6c65df7`](https://github.com/ardatan/graphql-mesh/commit/6c65df7a99baf36f6c5d07d2bcd14fa2166b4909)]:
  - @graphql-mesh/runtime@0.106.24

## 0.106.23

### Patch Changes

- Updated dependencies
  [[`03c4735`](https://github.com/ardatan/graphql-mesh/commit/03c4735aad653ebd43d67b592d335bcb4666fbb9)]:
  - @graphql-mesh/runtime@0.106.23

## 0.106.22

### Patch Changes

- Updated dependencies
  [[`d61bc96`](https://github.com/ardatan/graphql-mesh/commit/d61bc96b1c0143105251d7b6a6eed60551936274)]:
  - @graphql-mesh/runtime@0.106.22

## 0.106.21

### Patch Changes

- [#9120](https://github.com/ardatan/graphql-mesh/pull/9120)
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^11.0.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.0.0)
    (from `^10.11.0`, in `dependencies`)
- Updated dependencies
  [[`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`3f91b5a`](https://github.com/ardatan/graphql-mesh/commit/3f91b5a5ca6dcb470e0e3897dd96c607f6e358c8)]:
  - @graphql-mesh/runtime@0.106.21

## 0.106.20

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.20

## 0.106.19

### Patch Changes

- [#9027](https://github.com/ardatan/graphql-mesh/pull/9027)
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.11.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.11.0)
    (from `^10.8.0`, in `dependencies`)
- Updated dependencies
  [[`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2)]:
  - @graphql-mesh/runtime@0.106.19

## 0.106.18

### Patch Changes

- Updated dependencies
  [[`3987b80`](https://github.com/ardatan/graphql-mesh/commit/3987b80a7e8bbeb3fc65360ac6d4a96587cdb4e6)]:
  - @graphql-mesh/runtime@0.106.18

## 0.106.17

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.17

## 0.106.16

### Patch Changes

- Updated dependencies
  [[`322cebf`](https://github.com/ardatan/graphql-mesh/commit/322cebfb87f7cd8b8d0cd2e92fcf87f80d5ddd84)]:
  - @graphql-mesh/runtime@0.106.16

## 0.106.15

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.15

## 0.106.14

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.14

## 0.106.13

### Patch Changes

- Updated dependencies
  [[`dfc6bc1`](https://github.com/ardatan/graphql-mesh/commit/dfc6bc10769092e6e44bf93a516f8d4e3dd1c681),
  [`e4204ad`](https://github.com/ardatan/graphql-mesh/commit/e4204ad7ac39a247ee5ae0da18f2051e543ba1fb)]:
  - @graphql-mesh/runtime@0.106.13

## 0.106.12

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.12

## 0.106.11

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.11

## 0.106.10

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.10

## 0.106.9

### Patch Changes

- [#8722](https://github.com/ardatan/graphql-mesh/pull/8722)
  [`d07a448`](https://github.com/ardatan/graphql-mesh/commit/d07a4484ff6e3438fe8b8b11d2a2ac85802699ae)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@urql/core@^2.4.3 || ^4.0.0 || ^5.0.0 || ^6.0.0` ↗︎](https://www.npmjs.com/package/@urql/core/v/2.4.3)
    (from `^2.4.3 || ^4.0.0 || ^5.0.0`, in `peerDependencies`)
- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.9

## 0.106.8

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.8

## 0.106.7

### Patch Changes

- Updated dependencies
  [[`f76c07f`](https://github.com/ardatan/graphql-mesh/commit/f76c07f2bdd47f8a2593eb74b77a9e1a518afeb0)]:
  - @graphql-mesh/runtime@0.106.7

## 0.106.6

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.6

## 0.106.5

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.5

## 0.106.4

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.4

## 0.106.3

### Patch Changes

- Updated dependencies
  [[`0af3d0c`](https://github.com/ardatan/graphql-mesh/commit/0af3d0c77a0226b4f2339ba46012b3e00c13e65c),
  [`0af3d0c`](https://github.com/ardatan/graphql-mesh/commit/0af3d0c77a0226b4f2339ba46012b3e00c13e65c)]:
  - @graphql-mesh/runtime@0.106.3

## 0.106.2

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.2

## 0.106.1

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.1

## 0.106.0

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.0

## 0.105.23

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.105.23

## 0.105.22

### Patch Changes

- Updated dependencies
  [[`3f5e0a1`](https://github.com/ardatan/graphql-mesh/commit/3f5e0a13c8a07bd68ec19e4da94f34030cc7d3dc)]:
  - @graphql-mesh/runtime@0.105.22

## 0.105.21

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.105.21

## 0.105.20

### Patch Changes

- Updated dependencies
  [[`ab0863b`](https://github.com/ardatan/graphql-mesh/commit/ab0863ba367552e4b1ced1063ae7cb3a5f81b3b2)]:
  - @graphql-mesh/runtime@0.105.20

## 0.105.19

### Patch Changes

- Updated dependencies
  [[`acde564`](https://github.com/ardatan/graphql-mesh/commit/acde564bdc697115a3f5fe672eabeb38701af79d)]:
  - @graphql-mesh/runtime@0.105.19

## 0.105.18

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.105.18

## 0.105.17

### Patch Changes

- Updated dependencies
  [[`b44f8b7`](https://github.com/ardatan/graphql-mesh/commit/b44f8b7a413c8adb213b22fb8a243ca6aa06d2bd)]:
  - @graphql-mesh/runtime@0.105.17

## 0.105.16

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.105.16

## 0.105.15

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.105.15

## 0.105.14

### Patch Changes

- [#8362](https://github.com/ardatan/graphql-mesh/pull/8362)
  [`ce5e094`](https://github.com/ardatan/graphql-mesh/commit/ce5e0941e5a9445a0844d7225cf950a813011e9a)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.8.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.8.0)
    (from `^10.6.0`, in `dependencies`)
- Updated dependencies
  [[`ce5e094`](https://github.com/ardatan/graphql-mesh/commit/ce5e0941e5a9445a0844d7225cf950a813011e9a)]:
  - @graphql-mesh/runtime@0.105.14

## 0.105.13

### Patch Changes

- Updated dependencies
  [[`5180b06`](https://github.com/ardatan/graphql-mesh/commit/5180b068568042e764558a19194b8bae69354fe2)]:
  - @graphql-mesh/runtime@0.105.13

## 0.105.12

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.105.12

## 0.105.11

### Patch Changes

- [#8206](https://github.com/ardatan/graphql-mesh/pull/8206)
  [`36dc08b`](https://github.com/ardatan/graphql-mesh/commit/36dc08b0fd06a65301d3b10b3403cd90e40f5ee1)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Added dependency
    [`value-or-promise@^1.0.12` ↗︎](https://www.npmjs.com/package/value-or-promise/v/1.0.12) (to
    `dependencies`)

- [#8206](https://github.com/ardatan/graphql-mesh/pull/8206)
  [`36dc08b`](https://github.com/ardatan/graphql-mesh/commit/36dc08b0fd06a65301d3b10b3403cd90e40f5ee1)
  Thanks [@renovate](https://github.com/apps/renovate)! - Improvements on Executor typings

- Updated dependencies
  [[`36dc08b`](https://github.com/ardatan/graphql-mesh/commit/36dc08b0fd06a65301d3b10b3403cd90e40f5ee1)]:
  - @graphql-mesh/runtime@0.105.11

## 0.105.10

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.105.10

## 0.105.9

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.105.9

## 0.105.8

### Patch Changes

- Updated dependencies
  [[`93fb364`](https://github.com/ardatan/graphql-mesh/commit/93fb3643d90c52084725d79b586ace8ecd570911)]:
  - @graphql-mesh/runtime@0.105.8

## 0.105.7

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.105.7

## 0.105.6

### Patch Changes

- [#8092](https://github.com/ardatan/graphql-mesh/pull/8092)
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Added dependency
    [`@graphql-mesh/runtime@^0.105.5` ↗︎](https://www.npmjs.com/package/@graphql-mesh/runtime/v/0.105.5)
    (to `dependencies`)
  - Added dependency
    [`@graphql-tools/utils@^10.6.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.6.0)
    (to `dependencies`)
  - Added dependency [`tslib@^2.4.0` ↗︎](https://www.npmjs.com/package/tslib/v/2.4.0) (to
    `dependencies`)
  - Added dependency [`wonka@^6.3.1` ↗︎](https://www.npmjs.com/package/wonka/v/6.3.1) (to
    `dependencies`)
  - Removed dependency
    [`@graphql-mesh/runtime@^0.105.5` ↗︎](https://www.npmjs.com/package/@graphql-mesh/runtime/v/0.105.5)
    (from `peerDependencies`)
  - Removed dependency
    [`@graphql-tools/utils@^10.6.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.6.0)
    (from `peerDependencies`)
  - Removed dependency [`tslib@^2.4.0` ↗︎](https://www.npmjs.com/package/tslib/v/2.4.0) (from
    `peerDependencies`)
  - Removed dependency [`wonka@^6.3.1` ↗︎](https://www.npmjs.com/package/wonka/v/6.3.1) (from
    `peerDependencies`)
- Updated dependencies
  [[`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9)]:
  - @graphql-mesh/runtime@0.105.6

## 0.105.5

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.105.5

## 0.105.4

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.105.4

## 0.105.3

### Patch Changes

- Updated dependencies
  [[`6360755`](https://github.com/ardatan/graphql-mesh/commit/63607552017ed462c0555ad2e2ec6466c10d7ae4)]:
  - @graphql-mesh/runtime@0.105.3

## 0.105.2

### Patch Changes

- Updated dependencies
  [[`bfd8929`](https://github.com/ardatan/graphql-mesh/commit/bfd89297b0fe4dbdd0fecff8c35c316e874b9a56)]:
  - @graphql-mesh/runtime@0.105.2

## 0.105.1

### Patch Changes

- [#7978](https://github.com/ardatan/graphql-mesh/pull/7978)
  [`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.6.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.6.0)
    (from `^10.5.5`, in `peerDependencies`)
- Updated dependencies
  [[`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac)]:
  - @graphql-mesh/runtime@0.105.1

## 0.105.0

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.105.0

## 0.104.2

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.104.2

## 0.104.1

### Patch Changes

- Updated dependencies
  [[`eee53b9`](https://github.com/ardatan/graphql-mesh/commit/eee53b9f455653166c39bca627b3261fbefe4eb7)]:
  - @graphql-mesh/runtime@0.104.1

## 0.104.0

### Patch Changes

- Updated dependencies
  [[`ac82d44`](https://github.com/ardatan/graphql-mesh/commit/ac82d4437b3fafd6eafb21d5470cc6bae8b7b482)]:
  - @graphql-mesh/runtime@0.104.0

## 0.103.12

### Patch Changes

- Updated dependencies
  [[`de41fc2`](https://github.com/ardatan/graphql-mesh/commit/de41fc2932433f8da35b9de9492720e6c8c100af)]:
  - @graphql-mesh/runtime@0.103.12

## 0.103.11

### Patch Changes

- Updated dependencies
  [[`997b81c`](https://github.com/ardatan/graphql-mesh/commit/997b81c8a5d28508057806b4f16eecc5b713cf71)]:
  - @graphql-mesh/runtime@0.103.11

## 0.103.10

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.103.10

## 0.103.9

### Patch Changes

- Updated dependencies
  [[`518c42c`](https://github.com/ardatan/graphql-mesh/commit/518c42c5a2bee00e224df95c2beb758a28d1323c),
  [`359da22`](https://github.com/ardatan/graphql-mesh/commit/359da22a9785fbea4402b282a4104ff14697cc45)]:
  - @graphql-mesh/runtime@0.103.9

## 0.103.8

### Patch Changes

- [#7781](https://github.com/ardatan/graphql-mesh/pull/7781)
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.5.5` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.5.5)
    (from `^10.5.3`, in `peerDependencies`)
- Updated dependencies
  [[`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be)]:
  - @graphql-mesh/runtime@0.103.8

## 0.103.7

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.103.7

## 0.103.6

### Patch Changes

- Updated dependencies
  [[`7df3815`](https://github.com/ardatan/graphql-mesh/commit/7df381588b8f0934cf93d67cb9ac6268295f990e)]:
  - @graphql-mesh/runtime@0.103.6

## 0.103.5

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.103.5

## 0.103.4

### Patch Changes

- Updated dependencies
  [[`edbc074`](https://github.com/ardatan/graphql-mesh/commit/edbc074523ebc86114bb3342f86b7bcd9268d005)]:
  - @graphql-mesh/runtime@0.103.4

## 0.103.3

### Patch Changes

- Updated dependencies
  [[`14ec31f`](https://github.com/ardatan/graphql-mesh/commit/14ec31f95bc06e9a3d06fae387fc40cc534e01f4)]:
  - @graphql-mesh/runtime@0.103.3

## 0.103.2

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.103.2

## 0.103.1

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.103.1

## 0.103.0

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.103.0

## 0.102.0

### Patch Changes

- [#7497](https://github.com/ardatan/graphql-mesh/pull/7497)
  [`d784488`](https://github.com/ardatan/graphql-mesh/commit/d784488dcf04b3b0bf32f386baf8b48e1f20d27e)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.5.2` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.5.2)
    (from `^10.3.4`, in `peerDependencies`)

- [#7512](https://github.com/ardatan/graphql-mesh/pull/7512)
  [`190e9ec`](https://github.com/ardatan/graphql-mesh/commit/190e9ece9bc050a0564f3b5292ab5229e63d40a6)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.5.3` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.5.3)
    (from `^10.5.2`, in `peerDependencies`)
- Updated dependencies
  [[`d784488`](https://github.com/ardatan/graphql-mesh/commit/d784488dcf04b3b0bf32f386baf8b48e1f20d27e),
  [`190e9ec`](https://github.com/ardatan/graphql-mesh/commit/190e9ece9bc050a0564f3b5292ab5229e63d40a6)]:
  - @graphql-mesh/runtime@0.102.0

## 0.101.0

### Patch Changes

- [#7477](https://github.com/ardatan/graphql-mesh/pull/7477)
  [`c06a048`](https://github.com/ardatan/graphql-mesh/commit/c06a0482e7431683f0b75fde3aebbb97aca00c4c)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.3.4` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.3.4)
    (from `^10.2.3`, in `peerDependencies`)
- Updated dependencies
  [[`c06a048`](https://github.com/ardatan/graphql-mesh/commit/c06a0482e7431683f0b75fde3aebbb97aca00c4c)]:
  - @graphql-mesh/runtime@0.101.0

## 0.100.8

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.100.8

## 0.100.7

### Patch Changes

- Updated dependencies
  [[`6c67e77`](https://github.com/ardatan/graphql-mesh/commit/6c67e77d3c308615a733577293ecb6dd55793aeb)]:
  - @graphql-mesh/runtime@0.100.7

## 0.100.6

### Patch Changes

- Updated dependencies
  [[`f5214eb`](https://github.com/ardatan/graphql-mesh/commit/f5214eb67e6a4fb702695207968d66cef03ca4dd)]:
  - @graphql-mesh/runtime@0.100.6

## 0.100.5

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.100.5

## 0.100.4

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.100.4

## 0.100.3

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.100.3

## 0.100.2

### Patch Changes

- Updated dependencies
  [[`4bc495c`](https://github.com/ardatan/graphql-mesh/commit/4bc495c03493f18c85e11f3f5fb54b3c35d16d8e)]:
  - @graphql-mesh/runtime@0.100.2

## 0.100.1

### Patch Changes

- Updated dependencies
  [[`7800514`](https://github.com/ardatan/graphql-mesh/commit/780051468203f3e82e7fee4ac40ce8b8a2cb10a3)]:
  - @graphql-mesh/runtime@0.100.1

## 0.100.0

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.100.0

## 0.99.12

### Patch Changes

- [#7185](https://github.com/ardatan/graphql-mesh/pull/7185)
  [`0d916a4`](https://github.com/ardatan/graphql-mesh/commit/0d916a4b4603ca57a383337f42c51ef8d5f4ae3d)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.2.3` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.2.3)
    (from `^10.2.1`, in `peerDependencies`)
- Updated dependencies
  [[`0d916a4`](https://github.com/ardatan/graphql-mesh/commit/0d916a4b4603ca57a383337f42c51ef8d5f4ae3d)]:
  - @graphql-mesh/runtime@0.99.12

## 0.99.11

### Patch Changes

- Updated dependencies
  [[`7544594`](https://github.com/ardatan/graphql-mesh/commit/75445949f91f225ffed15491b8040b61ec4cf3ae)]:
  - @graphql-mesh/runtime@0.99.11

## 0.99.10

### Patch Changes

- Updated dependencies
  [[`6a99c52`](https://github.com/ardatan/graphql-mesh/commit/6a99c52644a399f9992487faa549907e36c73b9a)]:
  - @graphql-mesh/runtime@0.99.10

## 0.99.9

### Patch Changes

- Updated dependencies
  [[`88d6232`](https://github.com/ardatan/graphql-mesh/commit/88d623289e187435ddc88bbe3f4623a727101207)]:
  - @graphql-mesh/runtime@0.99.9

## 0.99.8

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.99.8

## 0.99.7

### Patch Changes

- [#7030](https://github.com/ardatan/graphql-mesh/pull/7030)
  [`270679b`](https://github.com/ardatan/graphql-mesh/commit/270679bb81046727ffe417800cbaa9924fb1bf5c)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.2.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.2.1)
    (from `^10.2.0`, in `peerDependencies`)
- Updated dependencies
  [[`270679b`](https://github.com/ardatan/graphql-mesh/commit/270679bb81046727ffe417800cbaa9924fb1bf5c)]:
  - @graphql-mesh/runtime@0.99.7

## 0.99.6

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.99.6

## 0.99.5

### Patch Changes

- Updated dependencies
  [[`fb59244`](https://github.com/ardatan/graphql-mesh/commit/fb592447c12950582881b24c0ca035a34d2ca48c)]:
  - @graphql-mesh/runtime@0.99.5

## 0.99.4

### Patch Changes

- Updated dependencies
  [[`d9b5137`](https://github.com/ardatan/graphql-mesh/commit/d9b513704f7083d523f03d1dbb379a5fb27580c4)]:
  - @graphql-mesh/runtime@0.99.4

## 0.99.3

### Patch Changes

- Updated dependencies
  [[`c47b2aa`](https://github.com/ardatan/graphql-mesh/commit/c47b2aa8c225f04157c1391c638f866bb01edffa)]:
  - @graphql-mesh/runtime@0.99.3

## 0.99.2

### Patch Changes

- [`96dd11d`](https://github.com/ardatan/graphql-mesh/commit/96dd11d3c5b70a4971e56d47c8b200d4dc980f38)
  Thanks [@ardatan](https://github.com/ardatan)! - Bump GraphQL Tools versions

- Updated dependencies
  [[`96dd11d`](https://github.com/ardatan/graphql-mesh/commit/96dd11d3c5b70a4971e56d47c8b200d4dc980f38)]:
  - @graphql-mesh/runtime@0.99.2

## 0.99.1

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.99.1

## 0.99.0

### Patch Changes

- Updated dependencies
  [[`2fcadce`](https://github.com/ardatan/graphql-mesh/commit/2fcadce67b9acbcab2a14aa9ea57dbb84101f0b5),
  [`666b79c`](https://github.com/ardatan/graphql-mesh/commit/666b79c5bd03f86da29b479b5902741b5ad506e8)]:
  - @graphql-mesh/runtime@0.99.0

## 0.98.8

### Patch Changes

- [#6786](https://github.com/ardatan/graphql-mesh/pull/6786)
  [`b5f9ebb`](https://github.com/ardatan/graphql-mesh/commit/b5f9ebb18e2ab6cc23e7805e848608ff67ee5fcd)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@urql/core@^2.4.3 || ^4.0.0 || ^5.0.0` ↗︎](https://www.npmjs.com/package/@urql/core/v/2.4.3)
    (from `^2.4.3 || ^4.0.0`, in `peerDependencies`)
- Updated dependencies
  [[`afe0cc5`](https://github.com/ardatan/graphql-mesh/commit/afe0cc5ddfc7a1291dc878c61793b58850ae848b)]:
  - @graphql-mesh/runtime@0.98.8

## 0.98.7

### Patch Changes

- Updated dependencies
  [[`c008dda`](https://github.com/ardatan/graphql-mesh/commit/c008ddae4bd617497a2a9bd70e8c90667c2b1ddc)]:
  - @graphql-mesh/runtime@0.98.7

## 0.98.6

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.98.6

## 0.98.5

### Patch Changes

- Updated dependencies
  [[`18e0d49`](https://github.com/ardatan/graphql-mesh/commit/18e0d495053f0b67fd1ba488270318e5d11309f8)]:
  - @graphql-mesh/runtime@0.98.5

## 0.98.4

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.98.4

## 0.98.3

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.98.3

## 0.98.2

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.98.2

## 0.98.1

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.98.1

## 0.98.0

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.98.0

## 0.97.7

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.97.7

## 0.97.6

### Patch Changes

- Updated dependencies
  [[`89d8dd6`](https://github.com/ardatan/graphql-mesh/commit/89d8dd6dde4b74a9c3edb3438ef23f2498d94276),
  [`4b3ea1d`](https://github.com/ardatan/graphql-mesh/commit/4b3ea1d4ac804341d8dcae289ec1eac37026b908)]:
  - @graphql-mesh/runtime@0.97.6

## 0.97.5

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.97.5

## 0.97.4

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.97.4

## 0.97.3

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.97.3

## 0.97.2

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.97.2

## 0.97.1

### Patch Changes

- Updated dependencies
  [[`730398204`](https://github.com/ardatan/graphql-mesh/commit/730398204176837acb13f2c0cf1e22a64c56bde9),
  [`0c4940802`](https://github.com/ardatan/graphql-mesh/commit/0c49408027896e99537683ee063231c5c0ac0a1b)]:
  - @graphql-mesh/runtime@0.97.1

## 0.97.0

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.97.0

## 0.96.13

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.96.13

## 0.96.12

### Patch Changes

- Updated dependencies
  [[`c859f220b`](https://github.com/Urigo/graphql-mesh/commit/c859f220bc3f7db125511a7b655c8688efe2b14b)]:
  - @graphql-mesh/runtime@0.96.12

## 0.96.11

### Patch Changes

- Updated dependencies
  [[`2eb8d2d56`](https://github.com/Urigo/graphql-mesh/commit/2eb8d2d561ac8aa2f0aff72b8d39bd88963d464c)]:
  - @graphql-mesh/runtime@0.96.11

## 0.96.10

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.96.10

## 0.96.9

### Patch Changes

- Updated dependencies
  [[`482d813a9`](https://github.com/Urigo/graphql-mesh/commit/482d813a9f75935024aa77872125d197f5fca3d0),
  [`482d813a9`](https://github.com/Urigo/graphql-mesh/commit/482d813a9f75935024aa77872125d197f5fca3d0)]:
  - @graphql-mesh/runtime@0.96.9

## 0.96.8

### Patch Changes

- Updated dependencies
  [[`41005ff7d`](https://github.com/Urigo/graphql-mesh/commit/41005ff7d240ef7803c7fcca0504aaf84be850b0)]:
  - @graphql-mesh/runtime@0.96.8

## 0.96.7

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.96.7

## 0.96.6

### Patch Changes

- Updated dependencies
  [[`675cc678a`](https://github.com/Urigo/graphql-mesh/commit/675cc678abb4922a7cad1aafd381dabd73721ffe),
  [`675cc678a`](https://github.com/Urigo/graphql-mesh/commit/675cc678abb4922a7cad1aafd381dabd73721ffe)]:
  - @graphql-mesh/runtime@0.96.6

## 0.96.5

### Patch Changes

- Updated dependencies
  [[`9c49c5f7f`](https://github.com/Urigo/graphql-mesh/commit/9c49c5f7f7aac44f2fe141ad3d895d2e97205b4b),
  [`9c49c5f7f`](https://github.com/Urigo/graphql-mesh/commit/9c49c5f7f7aac44f2fe141ad3d895d2e97205b4b)]:
  - @graphql-mesh/runtime@0.96.5

## 0.96.4

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.96.4

## 0.96.3

### Patch Changes

- Updated dependencies
  [[`a5ace966e`](https://github.com/Urigo/graphql-mesh/commit/a5ace966e18fac0ed71fb999078fb86499374ced)]:
  - @graphql-mesh/runtime@0.96.3

## 0.96.2

### Patch Changes

- Updated dependencies
  [[`d8da4b282`](https://github.com/Urigo/graphql-mesh/commit/d8da4b282ab15ab6d0ea24c78c172e31fa1170ea)]:
  - @graphql-mesh/runtime@0.96.2

## 0.96.1

### Patch Changes

- Updated dependencies
  [[`7cdc69e04`](https://github.com/Urigo/graphql-mesh/commit/7cdc69e0454ab99ea5c3b8072ac28da8f81a8796)]:
  - @graphql-mesh/runtime@0.96.1

## 0.96.0

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.96.0

## 0.95.4

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.95.4

## 0.95.3

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.95.3

## 0.95.2

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.95.2

## 0.95.1

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.95.1

## 0.95.0

### Patch Changes

- Updated dependencies
  [[`191f1cc88`](https://github.com/Urigo/graphql-mesh/commit/191f1cc88cdfa6f0ca5b735fbe8677bc2679c9e7)]:
  - @graphql-mesh/runtime@0.95.0

## 0.94.2

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.94.2

## 0.94.1

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.94.1

## 0.94.0

### Minor Changes

- [#5449](https://github.com/Urigo/graphql-mesh/pull/5449)
  [`ef520d91e`](https://github.com/Urigo/graphql-mesh/commit/ef520d91e6d1800ed63ef016ed74084261788371)
  Thanks [@ardatan](https://github.com/ardatan)! - Drop Node 14 support and require Node 16 or
  higher

### Patch Changes

- [#5446](https://github.com/Urigo/graphql-mesh/pull/5446)
  [`e881ea609`](https://github.com/Urigo/graphql-mesh/commit/e881ea609a1d355356c1dc04c7a42b00b6e86e0d)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^9.2.1 || ^10.0.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/9.2.1)
    (from `^9.2.1`, in `peerDependencies`)
- Updated dependencies
  [[`7fcc4e566`](https://github.com/Urigo/graphql-mesh/commit/7fcc4e566a4fbba5dd6ecb248ddfb95e4c270417),
  [`e881ea609`](https://github.com/Urigo/graphql-mesh/commit/e881ea609a1d355356c1dc04c7a42b00b6e86e0d),
  [`bc438f835`](https://github.com/Urigo/graphql-mesh/commit/bc438f83549599a544d956ccbb931cf44fb834f4),
  [`b52b4c7c1`](https://github.com/Urigo/graphql-mesh/commit/b52b4c7c1133a9904080c344dcb5140c1af67f2a),
  [`ef520d91e`](https://github.com/Urigo/graphql-mesh/commit/ef520d91e6d1800ed63ef016ed74084261788371)]:
  - @graphql-mesh/runtime@0.94.0

## 0.93.1

### Patch Changes

- [#5365](https://github.com/Urigo/graphql-mesh/pull/5365)
  [`1dd9a6940`](https://github.com/Urigo/graphql-mesh/commit/1dd9a694092094c7f00c6ca53686becadee62cb8)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-mesh/runtime@^0.93.0` ↗︎](https://www.npmjs.com/package/@graphql-mesh/runtime/v/0.93.0)
    (from `^1.0.0`, in `peerDependencies`)
- Updated dependencies
  [[`1dd9a6940`](https://github.com/Urigo/graphql-mesh/commit/1dd9a694092094c7f00c6ca53686becadee62cb8)]:
  - @graphql-mesh/runtime@0.93.1

## 11.0.0

### Patch Changes

- Updated dependencies
  [[`cff645677`](https://github.com/Urigo/graphql-mesh/commit/cff645677c680e248ed718e5bb98ece5a41f9c0f),
  [`72fe781c1`](https://github.com/Urigo/graphql-mesh/commit/72fe781c15f20ad2af792b8245aedfdcc742e048)]:
  - @graphql-mesh/runtime@1.0.0

## 10.0.4

### Patch Changes

- [#5146](https://github.com/Urigo/graphql-mesh/pull/5146)
  [`676e3ffc4`](https://github.com/Urigo/graphql-mesh/commit/676e3ffc4fe90550f69a709bbaf725815f1d50bd)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@urql/core@^2.4.3 || ^4.0.0` ↗︎](https://www.npmjs.com/package/@urql/core/v/2.4.3) (from
    `^2.4.3`, in `peerDependencies`)
  - Updated dependency [`wonka@^6.3.1` ↗︎](https://www.npmjs.com/package/wonka/v/6.3.1) (from
    `^4.0.15`, in `peerDependencies`)

- [#5273](https://github.com/Urigo/graphql-mesh/pull/5273)
  [`0834c7ede`](https://github.com/Urigo/graphql-mesh/commit/0834c7ede3557e5535825829f40add1398657790)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@urql/core@^2.4.3 || ^4.0.0` ↗︎](https://www.npmjs.com/package/@urql/core/v/2.4.3) (from
    `^2.4.3`, in `peerDependencies`)
- Updated dependencies
  [[`870de5dae`](https://github.com/Urigo/graphql-mesh/commit/870de5dae08a7e43d9aa0f52d5d504cffb4d8fc8)]:
  - @graphql-mesh/runtime@0.46.22

## 10.0.3

### Patch Changes

- [#5252](https://github.com/Urigo/graphql-mesh/pull/5252)
  [`c90eb5ac6`](https://github.com/Urigo/graphql-mesh/commit/c90eb5ac631507de1f49db68ca681193cc5a20b5)
  Thanks [@ardatan](https://github.com/ardatan)! - Make shared packages peer dependency

- Updated dependencies
  [[`c90eb5ac6`](https://github.com/Urigo/graphql-mesh/commit/c90eb5ac631507de1f49db68ca681193cc5a20b5)]:
  - @graphql-mesh/runtime@0.46.21

## 10.0.2

### Patch Changes

- [#5091](https://github.com/Urigo/graphql-mesh/pull/5091)
  [`89bb72165`](https://github.com/Urigo/graphql-mesh/commit/89bb7216580a05740a377962ae988a3674b6282e)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@9.2.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/9.2.1)
    (from `9.1.4`, in `dependencies`)
- Updated dependencies
  [[`89bb72165`](https://github.com/Urigo/graphql-mesh/commit/89bb7216580a05740a377962ae988a3674b6282e)]:
  - @graphql-mesh/runtime@0.46.8

## 10.0.1

### Patch Changes

- [#5028](https://github.com/Urigo/graphql-mesh/pull/5028)
  [`994813331`](https://github.com/Urigo/graphql-mesh/commit/99481333186e8471207e21ad14c7883f7215ce1c)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@9.1.4` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/9.1.4)
    (from `9.1.3`, in `dependencies`)

- [#4930](https://github.com/Urigo/graphql-mesh/pull/4930)
  [`c015b02a1`](https://github.com/Urigo/graphql-mesh/commit/c015b02a1aa50e4d760c3fd59f76dc5dfe587664)
  Thanks [@gilgardosh](https://github.com/gilgardosh)! - Prettier fixes

- Updated dependencies
  [[`ad938f485`](https://github.com/Urigo/graphql-mesh/commit/ad938f485a9b881a0379284ac582c6c599aa1117),
  [`994813331`](https://github.com/Urigo/graphql-mesh/commit/99481333186e8471207e21ad14c7883f7215ce1c),
  [`c015b02a1`](https://github.com/Urigo/graphql-mesh/commit/c015b02a1aa50e4d760c3fd59f76dc5dfe587664),
  [`4f0b102dd`](https://github.com/Urigo/graphql-mesh/commit/4f0b102ddb093a14c8dec613c3b59db88ba1069e)]:
  - @graphql-mesh/runtime@0.46.5

## 10.0.0

### Patch Changes

- Updated dependencies
  [[`3edaa00ac`](https://github.com/Urigo/graphql-mesh/commit/3edaa00ac772d519e351e620bfa670514db886e5)]:
  - @graphql-mesh/runtime@0.46.0

## 9.0.0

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
  [`1a28c92c2`](https://github.com/Urigo/graphql-mesh/commit/1a28c92c2d67b89b48581b7bb1414d1404428cdb)]:
  - @graphql-mesh/runtime@0.45.0

## 8.0.6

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
  [`990f649ef`](https://github.com/Urigo/graphql-mesh/commit/990f649ef8832bc786b89b0c15744d49a422bb03),
  [`db95881b5`](https://github.com/Urigo/graphql-mesh/commit/db95881b530053064425f476ccac7d552d44af33),
  [`7390ca341`](https://github.com/Urigo/graphql-mesh/commit/7390ca341c9135625f89f1e03a9d15938880154e)]:
  - @graphql-mesh/runtime@0.44.32

## 8.0.5

### Patch Changes

- [#4775](https://github.com/Urigo/graphql-mesh/pull/4775)
  [`a764fe0d3`](https://github.com/Urigo/graphql-mesh/commit/a764fe0d36928cd830e79942f8ab57cd70d2602a)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@9.0.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/9.0.1)
    (from `8.13.1`, in `dependencies`)
- Updated dependencies
  [[`d9c5c1195`](https://github.com/Urigo/graphql-mesh/commit/d9c5c119522a1c4cad455d62818e07a2b8f41005),
  [`a764fe0d3`](https://github.com/Urigo/graphql-mesh/commit/a764fe0d36928cd830e79942f8ab57cd70d2602a),
  [`85e5071d0`](https://github.com/Urigo/graphql-mesh/commit/85e5071d084d5372830213511f55f4a30a17bb33),
  [`9a56eb45b`](https://github.com/Urigo/graphql-mesh/commit/9a56eb45bcbaa1eb58d9d7537b5d08ca4fef658f)]:
  - @graphql-mesh/runtime@0.44.31

## 8.0.4

### Patch Changes

- [#4765](https://github.com/Urigo/graphql-mesh/pull/4765)
  [`f26714af8`](https://github.com/Urigo/graphql-mesh/commit/f26714af8afff2eb5384f7294f5d8856eb5cf20a)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@8.13.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.13.1)
    (from `8.13.0`, in `dependencies`)
- Updated dependencies
  [[`f26714af8`](https://github.com/Urigo/graphql-mesh/commit/f26714af8afff2eb5384f7294f5d8856eb5cf20a)]:
  - @graphql-mesh/runtime@0.44.30

## 8.0.3

### Patch Changes

- [#4745](https://github.com/Urigo/graphql-mesh/pull/4745)
  [`bfedc23d9`](https://github.com/Urigo/graphql-mesh/commit/bfedc23d978089d15d9b67320fde0e6f5ac762fd)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@8.13.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.13.0)
    (from `8.12.0`, in `dependencies`)
- Updated dependencies
  [[`bfedc23d9`](https://github.com/Urigo/graphql-mesh/commit/bfedc23d978089d15d9b67320fde0e6f5ac762fd),
  [`305dd2262`](https://github.com/Urigo/graphql-mesh/commit/305dd2262054f4173384c0af8f90e8879411bbe0)]:
  - @graphql-mesh/runtime@0.44.28

## 8.0.2

### Patch Changes

- [#4439](https://github.com/Urigo/graphql-mesh/pull/4439)
  [`78599180d`](https://github.com/Urigo/graphql-mesh/commit/78599180d76f71e6d23114a0115e6338785a44d2)
  Thanks [@gilgardosh](https://github.com/gilgardosh)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@8.12.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.12.0)
    (from `8.10.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/runtime@^0.44.3` ↗︎](https://www.npmjs.com/package/@graphql-mesh/runtime/v/null)
    (from `^0.43.0`, in `peerDependencies`)

- Updated dependencies
  [[`78599180d`](https://github.com/Urigo/graphql-mesh/commit/78599180d76f71e6d23114a0115e6338785a44d2),
  [`317f6b454`](https://github.com/Urigo/graphql-mesh/commit/317f6b454db59e351cf6360df5575248cb579dd4)]:
  - @graphql-mesh/runtime@0.44.4

## 8.0.1

### Patch Changes

- [#4466](https://github.com/Urigo/graphql-mesh/pull/4466)
  [`6f52af1c2`](https://github.com/Urigo/graphql-mesh/commit/6f52af1c2d6bf0a9de555a4d535b459ff2d8987f)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@8.12.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.12.0)
    (from `8.11.0`, in `dependencies`)

- Updated dependencies
  [[`6f52af1c2`](https://github.com/Urigo/graphql-mesh/commit/6f52af1c2d6bf0a9de555a4d535b459ff2d8987f)]:
  - @graphql-mesh/runtime@0.44.3

## 8.0.0

### Patch Changes

- Updated dependencies
  [[`24afabece`](https://github.com/Urigo/graphql-mesh/commit/24afabece51aee171f902776d3f59b4a17026c49),
  [`44b868196`](https://github.com/Urigo/graphql-mesh/commit/44b86819695a298e60b1d7b6c54ae2772e8f1588)]:
  - @graphql-mesh/runtime@0.44.0

## 7.0.1

### Patch Changes

- [#4443](https://github.com/Urigo/graphql-mesh/pull/4443)
  [`9dac0d835`](https://github.com/Urigo/graphql-mesh/commit/9dac0d8355148d86d75bceb4c4983960e8063c53)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@8.11.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.11.0)
    (from `8.10.1`, in `dependencies`)

- Updated dependencies
  [[`9dac0d835`](https://github.com/Urigo/graphql-mesh/commit/9dac0d8355148d86d75bceb4c4983960e8063c53)]:
  - @graphql-mesh/runtime@0.43.4

## 7.0.0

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
  [`d87907736`](https://github.com/Urigo/graphql-mesh/commit/d87907736588520628acb32d9a83e3d39dba7b2f),
  [`d87907736`](https://github.com/Urigo/graphql-mesh/commit/d87907736588520628acb32d9a83e3d39dba7b2f),
  [`15f315959`](https://github.com/Urigo/graphql-mesh/commit/15f315959f4eb70327e3df4c97fa081b75021f5f)]:
  - @graphql-mesh/runtime@0.43.0

## 6.0.0

### Patch Changes

- Updated dependencies
  [[`209717f0b`](https://github.com/Urigo/graphql-mesh/commit/209717f0b87a56326cfd37fb9f26cb1ccbc47b1a),
  [`209717f0b`](https://github.com/Urigo/graphql-mesh/commit/209717f0b87a56326cfd37fb9f26cb1ccbc47b1a)]:
  - @graphql-mesh/runtime@0.42.0

## 5.0.2

### Patch Changes

- [#4275](https://github.com/Urigo/graphql-mesh/pull/4275)
  [`a2e59dfdd`](https://github.com/Urigo/graphql-mesh/commit/a2e59dfdd70b8a7bc0e9d658ff1a53029757eaa2)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@8.10.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.10.0)
    (was `8.9.1`, in `dependencies`)

- Updated dependencies
  [[`a2e59dfdd`](https://github.com/Urigo/graphql-mesh/commit/a2e59dfdd70b8a7bc0e9d658ff1a53029757eaa2),
  [`991373717`](https://github.com/Urigo/graphql-mesh/commit/99137371708b7fe12b32dfcfe93d535507a7f968)]:
  - @graphql-mesh/runtime@0.41.9

## 5.0.1

### Patch Changes

- [#4263](https://github.com/Urigo/graphql-mesh/pull/4263)
  [`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@8.9.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.9.1)
    (was `8.9.0`, in `dependencies`)

- Updated dependencies
  [[`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73)]:
  - @graphql-mesh/runtime@0.41.8

## 5.0.0

### Patch Changes

- Updated dependencies [bcd9355ee]
  - @graphql-mesh/runtime@0.41.0

## 4.0.0

### Patch Changes

- Updated dependencies [0401c7617]
  - @graphql-mesh/runtime@0.40.0

## 3.0.0

### Patch Changes

- Updated dependencies [a0950ac6f]
  - @graphql-mesh/runtime@0.39.0

## 2.0.0

### Patch Changes

- Updated dependencies [d4754ad08]
  - @graphql-mesh/runtime@0.38.0

## 1.0.0

### Patch Changes

- Updated dependencies [ab93f1697]
  - @graphql-mesh/runtime@0.37.0

## 5.0.0

### Patch Changes

- Updated dependencies [13b9b30f7]
  - @graphql-mesh/runtime@0.36.0

## 4.0.0

### Patch Changes

- 974e703e2: Cleanup dependencies
- Updated dependencies [974e703e2]
- Updated dependencies [893d526ab]
  - @graphql-mesh/runtime@0.35.0

## 3.1.1

### Patch Changes

- efe797ff9: Fix typing issues and improve Urql and Apollo packages
- Updated dependencies [efe797ff9]
  - @graphql-mesh/runtime@0.34.5

## 3.1.0

### Minor Changes

- ac2f700bf: Improve options

### Patch Changes

- @graphql-mesh/runtime@0.34.4

## 3.0.1

### Patch Changes

- 7856f92d3: Bump all packages
- Updated dependencies [7856f92d3]
  - @graphql-mesh/runtime@0.34.1

## 3.0.0

### Patch Changes

- Updated dependencies [f963b57ce]
  - @graphql-mesh/runtime@0.34.0

## 2.0.1

### Patch Changes

- 2d5c6c72a: add Git repository link in package.json
- Updated dependencies [2d5c6c72a]
  - @graphql-mesh/runtime@0.33.8

## 2.0.0

### Patch Changes

- Updated dependencies [01bac6bb5]
- Updated dependencies [01bac6bb5]
  - @graphql-mesh/runtime@0.33.0

## 1.0.0

### Patch Changes

- Updated dependencies [268db0462]
  - @graphql-mesh/runtime@0.32.0

## 0.0.1

### Patch Changes

- 6f07de8fe: new URQL Exchange
- Updated dependencies [6f07de8fe]
- Updated dependencies [b481fbc39]
  - @graphql-mesh/runtime@0.31.8
