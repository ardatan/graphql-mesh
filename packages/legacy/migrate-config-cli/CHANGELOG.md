# @graphql-mesh/migrate-config-cli

## 2.0.0

### Major Changes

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
  [[`0e4859e`](https://github.com/ardatan/graphql-mesh/commit/0e4859e7a6e70120766e1172d26f7edc171950e0),
  [`c472c2f`](https://github.com/ardatan/graphql-mesh/commit/c472c2f0f57655cefcafcd82ec448500895b982c),
  [`549734f`](https://github.com/ardatan/graphql-mesh/commit/549734fd051161786281eb53d4ffab9d43be1e2c),
  [`21bbdba`](https://github.com/ardatan/graphql-mesh/commit/21bbdba9f9f90f517e281877525d85f1e9807a3a),
  [`ca6cf4c`](https://github.com/ardatan/graphql-mesh/commit/ca6cf4c9688d990f666dc81f25a41b4282580527),
  [`eecdd2e`](https://github.com/ardatan/graphql-mesh/commit/eecdd2eae980480f7a49e02de8679eefb337897d),
  [`ef3897f`](https://github.com/ardatan/graphql-mesh/commit/ef3897fd8ec24a04a5006a637546207f00ca2128),
  [`ba37943`](https://github.com/ardatan/graphql-mesh/commit/ba379435f3d5cf5fcaacde4ff97eccedf31806bd),
  [`105bac3`](https://github.com/ardatan/graphql-mesh/commit/105bac39fb28d52ea98a0f683d47b674149fdf5b),
  [`61da679`](https://github.com/ardatan/graphql-mesh/commit/61da679fc946374cbb6e18c9de1f4b158df9cc88),
  [`f9b41bc`](https://github.com/ardatan/graphql-mesh/commit/f9b41bc23325f130e39244b1748ba4e7eecd2b4f),
  [`c1aa88e`](https://github.com/ardatan/graphql-mesh/commit/c1aa88eda5339764dbcc7a347ae6e459a61ff2ca),
  [`080bc57`](https://github.com/ardatan/graphql-mesh/commit/080bc575d7f964fb219a797f903e77783f90966d),
  [`080bc57`](https://github.com/ardatan/graphql-mesh/commit/080bc575d7f964fb219a797f903e77783f90966d),
  [`080bc57`](https://github.com/ardatan/graphql-mesh/commit/080bc575d7f964fb219a797f903e77783f90966d),
  [`080bc57`](https://github.com/ardatan/graphql-mesh/commit/080bc575d7f964fb219a797f903e77783f90966d),
  [`080bc57`](https://github.com/ardatan/graphql-mesh/commit/080bc575d7f964fb219a797f903e77783f90966d),
  [`dc79228`](https://github.com/ardatan/graphql-mesh/commit/dc792289aca741ff81449c996ea38d50a5cb22cf),
  [`c1aa88e`](https://github.com/ardatan/graphql-mesh/commit/c1aa88eda5339764dbcc7a347ae6e459a61ff2ca),
  [`bb7fdc4`](https://github.com/ardatan/graphql-mesh/commit/bb7fdc4d4a9dbd188dbb4e0b0a3d42e8b575288b),
  [`a584bb7`](https://github.com/ardatan/graphql-mesh/commit/a584bb722b482e0cf71f2ef35f6c6c03166724d1),
  [`aed4169`](https://github.com/ardatan/graphql-mesh/commit/aed4169cbb9bcef41f4fbb17ecbc2530aa3ba6cc),
  [`22d5374`](https://github.com/ardatan/graphql-mesh/commit/22d5374bb8f54dfff352d1875a3772c81226a0ec),
  [`aed4169`](https://github.com/ardatan/graphql-mesh/commit/aed4169cbb9bcef41f4fbb17ecbc2530aa3ba6cc),
  [`a86eacb`](https://github.com/ardatan/graphql-mesh/commit/a86eacb12e47e8d343a771d5d27fbcb452070ca1),
  [`afe07c9`](https://github.com/ardatan/graphql-mesh/commit/afe07c9654cf75470d9acc594ccab28150d71e01)]:
  - @graphql-mesh/cli@0.104.0
  - @graphql-mesh/utils@0.108.0
  - @graphql-mesh/compose-cli@2.0.0
  - @graphql-mesh/config@0.112.0
  - @graphql-mesh/types@0.108.0

## 1.10.4

### Patch Changes

- Updated dependencies
  [[`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248),
  [`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248),
  [`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248),
  [`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248),
  [`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248)]:
  - @graphql-mesh/cli@0.103.4
  - @graphql-mesh/compose-cli@1.8.4
  - @graphql-mesh/config@0.111.3
  - @graphql-mesh/types@0.107.3
  - @graphql-mesh/utils@0.107.3

## 1.10.3

### Patch Changes

- Updated dependencies
  [[`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c),
  [`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c),
  [`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c),
  [`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c),
  [`58d3ab4`](https://github.com/ardatan/graphql-mesh/commit/58d3ab475a455ba4c924e07add6859b388783474),
  [`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c)]:
  - @graphql-mesh/cli@0.103.3
  - @graphql-mesh/compose-cli@1.8.3
  - @graphql-mesh/config@0.111.2
  - @graphql-mesh/types@0.107.2
  - @graphql-mesh/utils@0.107.2

## 1.10.2

### Patch Changes

- Updated dependencies
  [[`c7f0f3f`](https://github.com/ardatan/graphql-mesh/commit/c7f0f3f264a2f50d2b949b1bff2c8af44b38465d),
  [`c7f0f3f`](https://github.com/ardatan/graphql-mesh/commit/c7f0f3f264a2f50d2b949b1bff2c8af44b38465d)]:
  - @graphql-mesh/types@0.107.1
  - @graphql-mesh/compose-cli@1.8.2
  - @graphql-mesh/cli@0.103.2
  - @graphql-mesh/config@0.111.1
  - @graphql-mesh/utils@0.107.1

## 1.10.1

### Patch Changes

- Updated dependencies
  [[`6092e15`](https://github.com/ardatan/graphql-mesh/commit/6092e1539c92a0973569882955ae4bd5754a1b6d)]:
  - @graphql-mesh/cli@0.103.1
  - @graphql-mesh/compose-cli@1.8.1

## 1.10.0

### Patch Changes

- [#9628](https://github.com/ardatan/graphql-mesh/pull/9628)
  [`7aab706`](https://github.com/ardatan/graphql-mesh/commit/7aab706d9445b80efb56cd11ca47ce5ef5be7a51)
  Thanks [@ardatan](https://github.com/ardatan)! - Make v0 config migration testable and document
  handler/transform mappings. The CLI now fails without writing on unsupported config, supports
  `--dry-run` and `--force`, and maps more GraphQL/transform options instead of dumping YAML as-is.

- Updated dependencies
  [[`51b15f4`](https://github.com/ardatan/graphql-mesh/commit/51b15f445e07c8f8d892e0a21f0ae5b638ada74e),
  [`ab73b38`](https://github.com/ardatan/graphql-mesh/commit/ab73b383c4ef294891dda6c9c8598a9651494762),
  [`51b15f4`](https://github.com/ardatan/graphql-mesh/commit/51b15f445e07c8f8d892e0a21f0ae5b638ada74e)]:
  - @graphql-mesh/cli@0.103.0
  - @graphql-mesh/types@0.107.0
  - @graphql-mesh/compose-cli@1.8.0
  - @graphql-mesh/config@0.111.0
  - @graphql-mesh/utils@0.107.0

## 1.9.0

### Patch Changes

- Updated dependencies
  [[`b14fe65`](https://github.com/ardatan/graphql-mesh/commit/b14fe65bb198357064ba5dd1a804fd39f3e3ed74),
  [`11567cd`](https://github.com/ardatan/graphql-mesh/commit/11567cd6dbbbf59d15ee4702bd761cf758bd899b),
  [`c90f5fb`](https://github.com/ardatan/graphql-mesh/commit/c90f5fb1f85c4e0772d48946a8820e991b59551a),
  [`b14fe65`](https://github.com/ardatan/graphql-mesh/commit/b14fe65bb198357064ba5dd1a804fd39f3e3ed74),
  [`a7cbeef`](https://github.com/ardatan/graphql-mesh/commit/a7cbeef58ddea00c8f55630f943bbe8ea19bba26),
  [`b14fe65`](https://github.com/ardatan/graphql-mesh/commit/b14fe65bb198357064ba5dd1a804fd39f3e3ed74),
  [`b14fe65`](https://github.com/ardatan/graphql-mesh/commit/b14fe65bb198357064ba5dd1a804fd39f3e3ed74),
  [`e148b13`](https://github.com/ardatan/graphql-mesh/commit/e148b13d083683ed0f2589b23b8174b87a48d78e),
  [`07c7b8e`](https://github.com/ardatan/graphql-mesh/commit/07c7b8eb16138131aaa08e56adf577528874cc40)]:
  - @graphql-mesh/cli@0.102.0
  - @graphql-mesh/compose-cli@1.7.0
  - @graphql-mesh/utils@0.106.0
  - @graphql-mesh/types@0.106.0
  - @graphql-mesh/config@0.110.0

## 1.8.2

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/compose-cli@1.6.2
  - @graphql-mesh/cli@0.101.2

## 1.8.1

### Patch Changes

- Updated dependencies
  [[`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08),
  [`7383889`](https://github.com/ardatan/graphql-mesh/commit/738388968fcb0701dbdd2a6dcb9791e8d43c02ec),
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08),
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08),
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08),
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08)]:
  - @graphql-mesh/cli@0.101.1
  - @graphql-mesh/compose-cli@1.6.1
  - @graphql-mesh/config@0.109.1
  - @graphql-mesh/types@0.105.1
  - @graphql-mesh/utils@0.105.1

## 1.8.0

### Patch Changes

- [#9583](https://github.com/ardatan/graphql-mesh/pull/9583)
  [`478676c`](https://github.com/ardatan/graphql-mesh/commit/478676c5f97caad1b11bec1a4a0270cf76736623)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency [`prettier@^3.9.6` ↗︎](https://www.npmjs.com/package/prettier/v/3.9.6) (from
    `^3.9.5`, in `dependencies`)

- [#9583](https://github.com/ardatan/graphql-mesh/pull/9583)
  [`478676c`](https://github.com/ardatan/graphql-mesh/commit/478676c5f97caad1b11bec1a4a0270cf76736623)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency [`prettier@^3.9.6` ↗︎](https://www.npmjs.com/package/prettier/v/3.9.6) (from
    `^3.9.5`, in `dependencies`)
- Updated dependencies
  [[`478676c`](https://github.com/ardatan/graphql-mesh/commit/478676c5f97caad1b11bec1a4a0270cf76736623),
  [`478676c`](https://github.com/ardatan/graphql-mesh/commit/478676c5f97caad1b11bec1a4a0270cf76736623),
  [`b7def27`](https://github.com/ardatan/graphql-mesh/commit/b7def2769c68ce62b3c54c1b7282c3941715f94f)]:
  - @graphql-mesh/cli@0.101.0
  - @graphql-mesh/types@0.105.0
  - @graphql-mesh/compose-cli@1.6.0
  - @graphql-mesh/config@0.109.0
  - @graphql-mesh/utils@0.105.0

## 1.7.42

### Patch Changes

- [#9465](https://github.com/ardatan/graphql-mesh/pull/9465)
  [`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9)
  Thanks [@zcag](https://github.com/zcag)! - dependencies updates:
  - Updated dependency
    [`@graphql-mesh/cli@^0.100.53` ↗︎](https://www.npmjs.com/package/@graphql-mesh/cli/v/0.100.53)
    (from `^0.100.52`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/compose-cli@^1.5.33` ↗︎](https://www.npmjs.com/package/@graphql-mesh/compose-cli/v/1.5.33)
    (from `^1.5.32`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/config@^0.108.45` ↗︎](https://www.npmjs.com/package/@graphql-mesh/config/v/0.108.45)
    (from `^0.108.44`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/types@^0.104.29` ↗︎](https://www.npmjs.com/package/@graphql-mesh/types/v/0.104.29)
    (from `^0.104.28`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/utils@^0.104.37` ↗︎](https://www.npmjs.com/package/@graphql-mesh/utils/v/0.104.37)
    (from `^0.104.36`, in `dependencies`)
  - Updated dependency [`prettier@^3.8.4` ↗︎](https://www.npmjs.com/package/prettier/v/3.8.4) (from
    `^3.8.3`, in `dependencies`)

- [#9527](https://github.com/ardatan/graphql-mesh/pull/9527)
  [`59a2e76`](https://github.com/ardatan/graphql-mesh/commit/59a2e76f34757a4688705bd63be59e2945b2c6ad)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`prettier@^3.8.4` ↗︎](https://www.npmjs.com/package/prettier/v/3.8.4) (from
    `^3.8.3`, in `dependencies`)

- [#9545](https://github.com/ardatan/graphql-mesh/pull/9545)
  [`561db64`](https://github.com/ardatan/graphql-mesh/commit/561db645201e5e054f359c871a6b5a52e4c6fb71)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`prettier@^3.9.4` ↗︎](https://www.npmjs.com/package/prettier/v/3.9.4) (from
    `^3.8.4`, in `dependencies`)

- [#9551](https://github.com/ardatan/graphql-mesh/pull/9551)
  [`f27fa63`](https://github.com/ardatan/graphql-mesh/commit/f27fa635385fcbe2afdbe65831e415dfeba310b3)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`prettier@^3.9.5` ↗︎](https://www.npmjs.com/package/prettier/v/3.9.5) (from
    `^3.9.4`, in `dependencies`)
- Updated dependencies
  [[`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9),
  [`59a2e76`](https://github.com/ardatan/graphql-mesh/commit/59a2e76f34757a4688705bd63be59e2945b2c6ad),
  [`6282a71`](https://github.com/ardatan/graphql-mesh/commit/6282a71a56fe3d640e8d84f3459ad2ad7ab1edad),
  [`b28d9ec`](https://github.com/ardatan/graphql-mesh/commit/b28d9ec67ace89503fda762049b09111409b43bd),
  [`9aea3e9`](https://github.com/ardatan/graphql-mesh/commit/9aea3e9ad64deabc7ffd1e5855bff7e101ddff7f),
  [`cfa9cd9`](https://github.com/ardatan/graphql-mesh/commit/cfa9cd9fbd8df765218c280683cc694148d6fe39),
  [`d205b62`](https://github.com/ardatan/graphql-mesh/commit/d205b62d84ab20c04f2d1efe6cfd488019f27ca0),
  [`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9),
  [`6282a71`](https://github.com/ardatan/graphql-mesh/commit/6282a71a56fe3d640e8d84f3459ad2ad7ab1edad),
  [`b28d9ec`](https://github.com/ardatan/graphql-mesh/commit/b28d9ec67ace89503fda762049b09111409b43bd),
  [`d3812f6`](https://github.com/ardatan/graphql-mesh/commit/d3812f60f0285b10af52104ac89c1f21de44ec8a),
  [`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9),
  [`59a2e76`](https://github.com/ardatan/graphql-mesh/commit/59a2e76f34757a4688705bd63be59e2945b2c6ad),
  [`6282a71`](https://github.com/ardatan/graphql-mesh/commit/6282a71a56fe3d640e8d84f3459ad2ad7ab1edad),
  [`b28d9ec`](https://github.com/ardatan/graphql-mesh/commit/b28d9ec67ace89503fda762049b09111409b43bd),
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
  [`4c56adc`](https://github.com/ardatan/graphql-mesh/commit/4c56adc1bcc5d4179444b56d9ce2d46de6b81c91)]:
  - @graphql-mesh/cli@0.100.54
  - @graphql-mesh/compose-cli@1.5.34
  - @graphql-mesh/config@0.108.46
  - @graphql-mesh/types@0.104.30
  - @graphql-mesh/utils@0.104.38

## 1.7.41

### Patch Changes

- Updated dependencies
  [[`dbb27e6`](https://github.com/ardatan/graphql-mesh/commit/dbb27e635efbc621a3e07d594ad716f4cec1902f),
  [`f66010a`](https://github.com/ardatan/graphql-mesh/commit/f66010a83d75f83bf28dadf4d4d029bbdd47ad20),
  [`d957a64`](https://github.com/ardatan/graphql-mesh/commit/d957a64df17a7d27ffc2cef57c6cc8853544165c),
  [`69a8aac`](https://github.com/ardatan/graphql-mesh/commit/69a8aacd0566879cbd6fe806de3dfd43635f43d6),
  [`df3ebd7`](https://github.com/ardatan/graphql-mesh/commit/df3ebd703390658c879c3fab2184f1f0de205a0c),
  [`1da4b45`](https://github.com/ardatan/graphql-mesh/commit/1da4b4592fb8611c90004419a4362fefac51d63f),
  [`b94f803`](https://github.com/ardatan/graphql-mesh/commit/b94f803b02c8b3f3bb0dd83c2a4746a196a255f2),
  [`1da4b45`](https://github.com/ardatan/graphql-mesh/commit/1da4b4592fb8611c90004419a4362fefac51d63f),
  [`1da4b45`](https://github.com/ardatan/graphql-mesh/commit/1da4b4592fb8611c90004419a4362fefac51d63f),
  [`fa18e2d`](https://github.com/ardatan/graphql-mesh/commit/fa18e2dcb672c844274c6a0bef62a2f548402cfa),
  [`1da4b45`](https://github.com/ardatan/graphql-mesh/commit/1da4b4592fb8611c90004419a4362fefac51d63f),
  [`fa18e2d`](https://github.com/ardatan/graphql-mesh/commit/fa18e2dcb672c844274c6a0bef62a2f548402cfa),
  [`7cfc2a0`](https://github.com/ardatan/graphql-mesh/commit/7cfc2a0a04407313b464420851ebee0a40bbc2d3)]:
  - @graphql-mesh/cli@0.100.53
  - @graphql-mesh/compose-cli@1.5.33
  - @graphql-mesh/config@0.108.45
  - @graphql-mesh/types@0.104.29
  - @graphql-mesh/utils@0.104.37

## 1.7.40

### Patch Changes

- Updated dependencies
  [[`3aabd36`](https://github.com/ardatan/graphql-mesh/commit/3aabd36e7a6b5573e985e2836c624e0ab3a6b08c)]:
  - @graphql-mesh/cli@0.100.52
  - @graphql-mesh/compose-cli@1.5.32

## 1.7.39

### Patch Changes

- [#9429](https://github.com/ardatan/graphql-mesh/pull/9429)
  [`fa6f8ee`](https://github.com/ardatan/graphql-mesh/commit/fa6f8ee58af8b4203cc5fe1f9c79b7c266d25257)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`prettier@^3.8.3` ↗︎](https://www.npmjs.com/package/prettier/v/3.8.3) (from
    `^3.8.2`, in `dependencies`)
- Updated dependencies
  [[`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4),
  [`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4),
  [`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4),
  [`8c7b764`](https://github.com/ardatan/graphql-mesh/commit/8c7b764dbd84356244f6e84dc36b7a3c1fc37a71),
  [`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4),
  [`8c7b764`](https://github.com/ardatan/graphql-mesh/commit/8c7b764dbd84356244f6e84dc36b7a3c1fc37a71),
  [`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4),
  [`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4)]:
  - @graphql-mesh/cli@0.100.51
  - @graphql-mesh/compose-cli@1.5.31
  - @graphql-mesh/config@0.108.44
  - @graphql-mesh/types@0.104.28
  - @graphql-mesh/utils@0.104.36

## 1.7.38

### Patch Changes

- Updated dependencies
  [[`3acfd01`](https://github.com/ardatan/graphql-mesh/commit/3acfd01f0b4190717dcc223e8dcdeb04945c1eeb),
  [`3acfd01`](https://github.com/ardatan/graphql-mesh/commit/3acfd01f0b4190717dcc223e8dcdeb04945c1eeb)]:
  - @graphql-mesh/cli@0.100.50
  - @graphql-mesh/compose-cli@1.5.30

## 1.7.37

### Patch Changes

- [#9408](https://github.com/ardatan/graphql-mesh/pull/9408)
  [`e322e3b`](https://github.com/ardatan/graphql-mesh/commit/e322e3bddfaec9752ee2ae1e05c6568e45e2263d)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`prettier@^3.8.2` ↗︎](https://www.npmjs.com/package/prettier/v/3.8.2) (from
    `^3.8.1`, in `dependencies`)
- Updated dependencies
  [[`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5),
  [`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5),
  [`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5),
  [`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5),
  [`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5)]:
  - @graphql-mesh/cli@0.100.49
  - @graphql-mesh/compose-cli@1.5.29
  - @graphql-mesh/config@0.108.43
  - @graphql-mesh/types@0.104.27
  - @graphql-mesh/utils@0.104.35

## 1.7.36

### Patch Changes

- Updated dependencies
  [[`d745894`](https://github.com/ardatan/graphql-mesh/commit/d7458941ea51f1e5af5c850ab9c051ac1fc6719b)]:
  - @graphql-mesh/compose-cli@1.5.28

## 1.7.35

### Patch Changes

- Updated dependencies
  [[`5904514`](https://github.com/ardatan/graphql-mesh/commit/5904514273b0d29fc4581bbddf082b392175640a),
  [`5904514`](https://github.com/ardatan/graphql-mesh/commit/5904514273b0d29fc4581bbddf082b392175640a),
  [`5904514`](https://github.com/ardatan/graphql-mesh/commit/5904514273b0d29fc4581bbddf082b392175640a),
  [`bc4b5d0`](https://github.com/ardatan/graphql-mesh/commit/bc4b5d05a92038cb5c0367e4e3c86330811f8065)]:
  - @graphql-mesh/cli@0.100.48
  - @graphql-mesh/compose-cli@1.5.27
  - @graphql-mesh/config@0.108.42

## 1.7.34

### Patch Changes

- Updated dependencies
  [[`d874091`](https://github.com/ardatan/graphql-mesh/commit/d874091f0711ef7cb376b3f121d891911a2ca52b)]:
  - @graphql-mesh/config@0.108.41
  - @graphql-mesh/cli@0.100.47

## 1.7.33

### Patch Changes

- Updated dependencies
  [[`efd48d3`](https://github.com/ardatan/graphql-mesh/commit/efd48d3e994b4db8415bc3eaf929bfbc40d80983),
  [`efd48d3`](https://github.com/ardatan/graphql-mesh/commit/efd48d3e994b4db8415bc3eaf929bfbc40d80983),
  [`95a2d10`](https://github.com/ardatan/graphql-mesh/commit/95a2d10aa98bf5818debb7e1a21d493cea6dada2),
  [`efd48d3`](https://github.com/ardatan/graphql-mesh/commit/efd48d3e994b4db8415bc3eaf929bfbc40d80983),
  [`95a2d10`](https://github.com/ardatan/graphql-mesh/commit/95a2d10aa98bf5818debb7e1a21d493cea6dada2),
  [`95a2d10`](https://github.com/ardatan/graphql-mesh/commit/95a2d10aa98bf5818debb7e1a21d493cea6dada2),
  [`95a2d10`](https://github.com/ardatan/graphql-mesh/commit/95a2d10aa98bf5818debb7e1a21d493cea6dada2)]:
  - @graphql-mesh/cli@0.100.46
  - @graphql-mesh/compose-cli@1.5.26
  - @graphql-mesh/config@0.108.40
  - @graphql-mesh/types@0.104.26
  - @graphql-mesh/utils@0.104.34

## 1.7.32

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/cli@0.100.45

## 1.7.31

### Patch Changes

- Updated dependencies
  [[`8536e3f`](https://github.com/ardatan/graphql-mesh/commit/8536e3fec16fe2d1b31e2b43cf8684d347d348c5),
  [`45bb6de`](https://github.com/ardatan/graphql-mesh/commit/45bb6dec17b81e9048945e4d3a3dd741a6f4824b),
  [`3df9831`](https://github.com/ardatan/graphql-mesh/commit/3df9831771d8d5da5f6fab0144121fcdee4c79e1),
  [`a0b0a27`](https://github.com/ardatan/graphql-mesh/commit/a0b0a2771304af1b9488eb2cc9b943fd5eabf59f),
  [`46d8eed`](https://github.com/ardatan/graphql-mesh/commit/46d8eed3af7a7531e744da1d6b3449c332e3abb1)]:
  - @graphql-mesh/cli@0.100.44
  - @graphql-mesh/utils@0.104.33
  - @graphql-mesh/compose-cli@1.5.25
  - @graphql-mesh/config@0.108.39

## 1.7.30

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/compose-cli@1.5.24
  - @graphql-mesh/utils@0.104.32
  - @graphql-mesh/cli@0.100.43
  - @graphql-mesh/config@0.108.38

## 1.7.29

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/compose-cli@1.5.23
  - @graphql-mesh/utils@0.104.31
  - @graphql-mesh/cli@0.100.42
  - @graphql-mesh/config@0.108.37

## 1.7.28

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/config@0.108.36
  - @graphql-mesh/compose-cli@1.5.22
  - @graphql-mesh/utils@0.104.30
  - @graphql-mesh/cli@0.100.41

## 1.7.27

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/compose-cli@1.5.21
  - @graphql-mesh/utils@0.104.29
  - @graphql-mesh/cli@0.100.40
  - @graphql-mesh/config@0.108.35

## 1.7.26

### Patch Changes

- Updated dependencies
  [[`300aea0`](https://github.com/ardatan/graphql-mesh/commit/300aea0f32edb9da7a13562fbec35bf31fb40a91),
  [`300aea0`](https://github.com/ardatan/graphql-mesh/commit/300aea0f32edb9da7a13562fbec35bf31fb40a91),
  [`78d1cd4`](https://github.com/ardatan/graphql-mesh/commit/78d1cd477d47be3ebdcac7133e41f30cf6bf67c6)]:
  - @graphql-mesh/types@0.104.25
  - @graphql-mesh/utils@0.104.28
  - @graphql-mesh/cli@0.100.39
  - @graphql-mesh/compose-cli@1.5.20
  - @graphql-mesh/config@0.108.34

## 1.7.25

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/compose-cli@1.5.19

## 1.7.24

### Patch Changes

- Updated dependencies
  [[`2c80833`](https://github.com/ardatan/graphql-mesh/commit/2c80833a1a11531aa37d35f9e64d9e97e1c6d728),
  [`2c80833`](https://github.com/ardatan/graphql-mesh/commit/2c80833a1a11531aa37d35f9e64d9e97e1c6d728)]:
  - @graphql-mesh/types@0.104.24
  - @graphql-mesh/utils@0.104.27
  - @graphql-mesh/compose-cli@1.5.18
  - @graphql-mesh/cli@0.100.38
  - @graphql-mesh/config@0.108.33

## 1.7.23

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/cli@0.100.37
  - @graphql-mesh/compose-cli@1.5.17
  - @graphql-mesh/utils@0.104.26
  - @graphql-mesh/config@0.108.32

## 1.7.22

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/cli@0.100.36

## 1.7.21

### Patch Changes

- Updated dependencies
  [[`d90b2c9`](https://github.com/ardatan/graphql-mesh/commit/d90b2c9b97ae6db771a006c3e24b8521b626d5bd),
  [`d90b2c9`](https://github.com/ardatan/graphql-mesh/commit/d90b2c9b97ae6db771a006c3e24b8521b626d5bd)]:
  - @graphql-mesh/cli@0.100.35

## 1.7.20

### Patch Changes

- Updated dependencies
  [[`dd6f9ef`](https://github.com/ardatan/graphql-mesh/commit/dd6f9ef66a753e6e4e02fea563f7a691928db5f8),
  [`2c11723`](https://github.com/ardatan/graphql-mesh/commit/2c1172385f90b1b2783663870eccb7b4fff7ef71),
  [`bf8c904`](https://github.com/ardatan/graphql-mesh/commit/bf8c90428614f9753e705ab6e315b15317db2f9e),
  [`2c11723`](https://github.com/ardatan/graphql-mesh/commit/2c1172385f90b1b2783663870eccb7b4fff7ef71)]:
  - @graphql-mesh/cli@0.100.34
  - @graphql-mesh/compose-cli@1.5.16
  - @graphql-mesh/config@0.108.31

## 1.7.19

### Patch Changes

- [#9283](https://github.com/ardatan/graphql-mesh/pull/9283)
  [`4f81520`](https://github.com/ardatan/graphql-mesh/commit/4f815200bde9abc509e6ce94a755b4eda333a112)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - BREAKING:
  experimental\_\_persistedDocuments is now renamed to persistedDocuments

- Updated dependencies
  [[`485ca58`](https://github.com/ardatan/graphql-mesh/commit/485ca58e8b692c2d8cb2c654dc17fde5ba69078f),
  [`4f81520`](https://github.com/ardatan/graphql-mesh/commit/4f815200bde9abc509e6ce94a755b4eda333a112),
  [`4f81520`](https://github.com/ardatan/graphql-mesh/commit/4f815200bde9abc509e6ce94a755b4eda333a112),
  [`4f81520`](https://github.com/ardatan/graphql-mesh/commit/4f815200bde9abc509e6ce94a755b4eda333a112)]:
  - @graphql-mesh/cli@0.100.33
  - @graphql-mesh/compose-cli@1.5.15
  - @graphql-mesh/config@0.108.30
  - @graphql-mesh/types@0.104.23
  - @graphql-mesh/utils@0.104.25

## 1.7.18

### Patch Changes

- Updated dependencies
  [[`ace8c95`](https://github.com/ardatan/graphql-mesh/commit/ace8c958b407c95e2c836afe65cf68df178c0201)]:
  - @graphql-mesh/cli@0.100.32
  - @graphql-mesh/compose-cli@1.5.14

## 1.7.17

### Patch Changes

- Updated dependencies
  [[`a442cbe`](https://github.com/ardatan/graphql-mesh/commit/a442cbe66898dcc5ddb2451e268176fa4cd97633),
  [`a442cbe`](https://github.com/ardatan/graphql-mesh/commit/a442cbe66898dcc5ddb2451e268176fa4cd97633),
  [`080aca9`](https://github.com/ardatan/graphql-mesh/commit/080aca90b3d102791d01ee4d3a9405dacadb06da)]:
  - @graphql-mesh/types@0.104.22
  - @graphql-mesh/utils@0.104.24
  - @graphql-mesh/compose-cli@1.5.13
  - @graphql-mesh/config@0.108.29
  - @graphql-mesh/cli@0.100.31

## 1.7.16

### Patch Changes

- Updated dependencies
  [[`58b1e03`](https://github.com/ardatan/graphql-mesh/commit/58b1e03414146df6ea7c865bc3c3cc6078ac84da),
  [`58b1e03`](https://github.com/ardatan/graphql-mesh/commit/58b1e03414146df6ea7c865bc3c3cc6078ac84da)]:
  - @graphql-mesh/cli@0.100.30
  - @graphql-mesh/compose-cli@1.5.12

## 1.7.15

### Patch Changes

- Updated dependencies
  [[`ec81ee4`](https://github.com/ardatan/graphql-mesh/commit/ec81ee4927ffb9a9e3cd450d822d453338f5b1c5),
  [`9d8b2b0`](https://github.com/ardatan/graphql-mesh/commit/9d8b2b05544d5238ad9d87837fd909cdccd547dd)]:
  - @graphql-mesh/cli@0.100.29

## 1.7.14

### Patch Changes

- Updated dependencies
  [[`bf58d6d`](https://github.com/ardatan/graphql-mesh/commit/bf58d6d710f653baf621680e7e86b463a658fd28),
  [`d213cd9`](https://github.com/ardatan/graphql-mesh/commit/d213cd912412c65602120243094795c9a1b5a28e),
  [`d213cd9`](https://github.com/ardatan/graphql-mesh/commit/d213cd912412c65602120243094795c9a1b5a28e)]:
  - @graphql-mesh/config@0.108.28
  - @graphql-mesh/types@0.104.21
  - @graphql-mesh/utils@0.104.23
  - @graphql-mesh/cli@0.100.28
  - @graphql-mesh/compose-cli@1.5.11

## 1.7.13

### Patch Changes

- [#9166](https://github.com/ardatan/graphql-mesh/pull/9166)
  [`2785642`](https://github.com/ardatan/graphql-mesh/commit/27856429d8ee3216ebf0347efc7f4b7dccdd5311)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`prettier@^3.8.1` ↗︎](https://www.npmjs.com/package/prettier/v/3.8.1) (from
    `^3.8.0`, in `dependencies`)
- Updated dependencies
  [[`e077ce4`](https://github.com/ardatan/graphql-mesh/commit/e077ce4afbb9b97642f5d14c8f93e1a2c1641b45),
  [`91e65e3`](https://github.com/ardatan/graphql-mesh/commit/91e65e3faf9c956ef60c24f91b329ee51666fe23),
  [`b25cc8e`](https://github.com/ardatan/graphql-mesh/commit/b25cc8e496bce38cb1e2d71c8445d7eafe738c89),
  [`91e65e3`](https://github.com/ardatan/graphql-mesh/commit/91e65e3faf9c956ef60c24f91b329ee51666fe23),
  [`6c65df7`](https://github.com/ardatan/graphql-mesh/commit/6c65df7a99baf36f6c5d07d2bcd14fa2166b4909),
  [`6c65df7`](https://github.com/ardatan/graphql-mesh/commit/6c65df7a99baf36f6c5d07d2bcd14fa2166b4909),
  [`6e3779c`](https://github.com/ardatan/graphql-mesh/commit/6e3779c7672c582e7a53779669300d0f3c8c5d95)]:
  - @graphql-mesh/cli@0.100.27
  - @graphql-mesh/compose-cli@1.5.10
  - @graphql-mesh/types@0.104.20
  - @graphql-mesh/utils@0.104.22
  - @graphql-mesh/config@0.108.27

## 1.7.12

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/cli@0.100.26
  - @graphql-mesh/config@0.108.26

## 1.7.11

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/cli@0.100.25
  - @graphql-mesh/config@0.108.25
  - @graphql-mesh/compose-cli@1.5.9
  - @graphql-mesh/utils@0.104.21

## 1.7.10

### Patch Changes

- Updated dependencies
  [[`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`3f91b5a`](https://github.com/ardatan/graphql-mesh/commit/3f91b5a5ca6dcb470e0e3897dd96c607f6e358c8),
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`3f91b5a`](https://github.com/ardatan/graphql-mesh/commit/3f91b5a5ca6dcb470e0e3897dd96c607f6e358c8)]:
  - @graphql-mesh/cli@0.100.24
  - @graphql-mesh/compose-cli@1.5.8
  - @graphql-mesh/config@0.108.24
  - @graphql-mesh/types@0.104.19
  - @graphql-mesh/utils@0.104.20

## 1.7.9

### Patch Changes

- Updated dependencies
  [[`81e31f6`](https://github.com/ardatan/graphql-mesh/commit/81e31f6bbd34b0ec043d818182694740ab1c32a4)]:
  - @graphql-mesh/cli@0.100.23
  - @graphql-mesh/compose-cli@1.5.7
  - @graphql-mesh/utils@0.104.19
  - @graphql-mesh/config@0.108.23

## 1.7.8

### Patch Changes

- Updated dependencies
  [[`3d12bc1`](https://github.com/ardatan/graphql-mesh/commit/3d12bc1ebb223d3d00c76add906c4c28bd2601fc),
  [`3d12bc1`](https://github.com/ardatan/graphql-mesh/commit/3d12bc1ebb223d3d00c76add906c4c28bd2601fc)]:
  - @graphql-mesh/cli@0.100.22
  - @graphql-mesh/config@0.108.22
  - @graphql-mesh/compose-cli@1.5.6

## 1.7.7

### Patch Changes

- [#9037](https://github.com/ardatan/graphql-mesh/pull/9037)
  [`7c0b01e`](https://github.com/ardatan/graphql-mesh/commit/7c0b01e01b61853feb95ae5b5c4045507c5def1c)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`prettier@^3.7.4` ↗︎](https://www.npmjs.com/package/prettier/v/3.7.4) (from
    `^3.7.1`, in `dependencies`)
- Updated dependencies
  [[`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2),
  [`7c0b01e`](https://github.com/ardatan/graphql-mesh/commit/7c0b01e01b61853feb95ae5b5c4045507c5def1c),
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2),
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2),
  [`7c0b01e`](https://github.com/ardatan/graphql-mesh/commit/7c0b01e01b61853feb95ae5b5c4045507c5def1c),
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2),
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2)]:
  - @graphql-mesh/cli@0.100.21
  - @graphql-mesh/compose-cli@1.5.5
  - @graphql-mesh/config@0.108.21
  - @graphql-mesh/types@0.104.18
  - @graphql-mesh/utils@0.104.18

## 1.7.6

### Patch Changes

- Updated dependencies
  [[`3987b80`](https://github.com/ardatan/graphql-mesh/commit/3987b80a7e8bbeb3fc65360ac6d4a96587cdb4e6),
  [`3987b80`](https://github.com/ardatan/graphql-mesh/commit/3987b80a7e8bbeb3fc65360ac6d4a96587cdb4e6)]:
  - @graphql-mesh/types@0.104.17
  - @graphql-mesh/utils@0.104.17
  - @graphql-mesh/config@0.108.20
  - @graphql-mesh/cli@0.100.20
  - @graphql-mesh/compose-cli@1.5.4

## 1.7.5

### Patch Changes

- Updated dependencies
  [[`123ad56`](https://github.com/ardatan/graphql-mesh/commit/123ad567d0ab84b7a6f7f47669c7fb172b239b00)]:
  - @graphql-mesh/cli@0.100.19
  - @graphql-mesh/config@0.108.19

## 1.7.4

### Patch Changes

- Updated dependencies
  [[`bb42d37`](https://github.com/ardatan/graphql-mesh/commit/bb42d37196e37c18289699db1a57aa3efd9a8a88),
  [`bb42d37`](https://github.com/ardatan/graphql-mesh/commit/bb42d37196e37c18289699db1a57aa3efd9a8a88)]:
  - @graphql-mesh/types@0.104.16
  - @graphql-mesh/cli@0.100.18
  - @graphql-mesh/config@0.108.18
  - @graphql-mesh/compose-cli@1.5.3
  - @graphql-mesh/utils@0.104.16

## 1.7.3

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/cli@0.100.17
  - @graphql-mesh/config@0.108.17

## 1.7.2

### Patch Changes

- Updated dependencies
  [[`b077f20`](https://github.com/ardatan/graphql-mesh/commit/b077f2014379934deee9803adbed754926550098)]:
  - @graphql-mesh/types@0.104.15
  - @graphql-mesh/compose-cli@1.5.2
  - @graphql-mesh/cli@0.100.16
  - @graphql-mesh/config@0.108.16
  - @graphql-mesh/utils@0.104.15

## 1.7.1

### Patch Changes

- Updated dependencies
  [[`1db3c6b`](https://github.com/ardatan/graphql-mesh/commit/1db3c6bc7e1b88e246b4e27562072312ea2bd266)]:
  - @graphql-mesh/types@0.104.14
  - @graphql-mesh/compose-cli@1.5.1
  - @graphql-mesh/cli@0.100.15
  - @graphql-mesh/config@0.108.15
  - @graphql-mesh/utils@0.104.14

## 1.7.0

### Patch Changes

- Updated dependencies
  [[`9ed6940`](https://github.com/ardatan/graphql-mesh/commit/9ed6940b904acff47d7fc8e0fbe52d7da9e304f2)]:
  - @graphql-mesh/compose-cli@1.5.0

## 1.6.19

### Patch Changes

- Updated dependencies
  [[`b6d7fd0`](https://github.com/ardatan/graphql-mesh/commit/b6d7fd033d7328f322bbf4eca11bec14730d004b),
  [`fe339fa`](https://github.com/ardatan/graphql-mesh/commit/fe339fa0a652b5e723afab9e7a3c4a5cb11a44d2),
  [`b6d7fd0`](https://github.com/ardatan/graphql-mesh/commit/b6d7fd033d7328f322bbf4eca11bec14730d004b),
  [`e4204ad`](https://github.com/ardatan/graphql-mesh/commit/e4204ad7ac39a247ee5ae0da18f2051e543ba1fb),
  [`dfc6bc1`](https://github.com/ardatan/graphql-mesh/commit/dfc6bc10769092e6e44bf93a516f8d4e3dd1c681),
  [`dfc6bc1`](https://github.com/ardatan/graphql-mesh/commit/dfc6bc10769092e6e44bf93a516f8d4e3dd1c681),
  [`865b000`](https://github.com/ardatan/graphql-mesh/commit/865b000024850b1d98fe39244e8eb432e4c04d38)]:
  - @graphql-mesh/cli@0.100.14
  - @graphql-mesh/compose-cli@1.4.18
  - @graphql-mesh/config@0.108.14
  - @graphql-mesh/types@0.104.13
  - @graphql-mesh/utils@0.104.13

## 1.6.18

### Patch Changes

- Updated dependencies
  [[`8c1456d`](https://github.com/ardatan/graphql-mesh/commit/8c1456d4c87b2fd0aabdf0e69fa6045672d89c17),
  [`ffec6e7`](https://github.com/ardatan/graphql-mesh/commit/ffec6e7ae007b7019a895d4dbee79177a4a0a13e)]:
  - @graphql-mesh/compose-cli@1.4.17
  - @graphql-mesh/utils@0.104.12
  - @graphql-mesh/cli@0.100.13
  - @graphql-mesh/config@0.108.13
  - @graphql-mesh/types@0.104.12

## 1.6.17

### Patch Changes

- Updated dependencies
  [[`d61faf0`](https://github.com/ardatan/graphql-mesh/commit/d61faf0370969cbd83acf04f4ca2f1c9253cc0e7)]:
  - @graphql-mesh/utils@0.104.11
  - @graphql-mesh/compose-cli@1.4.16
  - @graphql-mesh/cli@0.100.12
  - @graphql-mesh/config@0.108.12
  - @graphql-mesh/types@0.104.11

## 1.6.16

### Patch Changes

- Updated dependencies
  [[`7852ccd`](https://github.com/ardatan/graphql-mesh/commit/7852ccde178e590740d533fcfc29dd1f74a91859),
  [`7852ccd`](https://github.com/ardatan/graphql-mesh/commit/7852ccde178e590740d533fcfc29dd1f74a91859)]:
  - @graphql-mesh/utils@0.104.10
  - @graphql-mesh/compose-cli@1.4.15
  - @graphql-mesh/cli@0.100.11
  - @graphql-mesh/config@0.108.11
  - @graphql-mesh/types@0.104.10

## 1.6.15

### Patch Changes

- Updated dependencies
  [[`0c18fe1`](https://github.com/ardatan/graphql-mesh/commit/0c18fe12b1d92af006e945b19e9207cb16a1ee7e)]:
  - @graphql-mesh/config@0.108.10
  - @graphql-mesh/types@0.104.9
  - @graphql-mesh/utils@0.104.9
  - @graphql-mesh/cli@0.100.10
  - @graphql-mesh/compose-cli@1.4.14

## 1.6.14

### Patch Changes

- Updated dependencies
  [[`fb6e935`](https://github.com/ardatan/graphql-mesh/commit/fb6e935c059d1508f60c7e1105df865a76aeec07),
  [`fb6e935`](https://github.com/ardatan/graphql-mesh/commit/fb6e935c059d1508f60c7e1105df865a76aeec07),
  [`fb6e935`](https://github.com/ardatan/graphql-mesh/commit/fb6e935c059d1508f60c7e1105df865a76aeec07),
  [`f63a9d7`](https://github.com/ardatan/graphql-mesh/commit/f63a9d72f17afaa6a6c7ffb9e9351b8a8cfc11ca)]:
  - @graphql-mesh/types@0.104.8
  - @graphql-mesh/utils@0.104.8
  - @graphql-mesh/compose-cli@1.4.13
  - @graphql-mesh/cli@0.100.9
  - @graphql-mesh/config@0.108.9

## 1.6.13

### Patch Changes

- Updated dependencies
  [[`7476c9a`](https://github.com/ardatan/graphql-mesh/commit/7476c9afe897ed070dd1424f1b17919cd581670a),
  [`9b94301`](https://github.com/ardatan/graphql-mesh/commit/9b94301af8596f97d5524a843769074db5c9d45d),
  [`c37c23b`](https://github.com/ardatan/graphql-mesh/commit/c37c23bae7f95ea4580b66c57c7e160a485614cf)]:
  - @graphql-mesh/compose-cli@1.4.12
  - @graphql-mesh/types@0.104.7
  - @graphql-mesh/utils@0.104.7
  - @graphql-mesh/cli@0.100.8
  - @graphql-mesh/config@0.108.8

## 1.6.12

### Patch Changes

- Updated dependencies
  [[`e2666bc`](https://github.com/ardatan/graphql-mesh/commit/e2666bc151e63f319fe65d2f3e18bdfe1e305b2a)]:
  - @graphql-mesh/utils@0.104.6
  - @graphql-mesh/compose-cli@1.4.11
  - @graphql-mesh/cli@0.100.7
  - @graphql-mesh/config@0.108.7
  - @graphql-mesh/types@0.104.6

## 1.6.11

### Patch Changes

- Updated dependencies
  [[`9d61d75`](https://github.com/ardatan/graphql-mesh/commit/9d61d75c462a577b5fa4fe3285370abb6ea064c8)]:
  - @graphql-mesh/utils@0.104.5
  - @graphql-mesh/compose-cli@1.4.10
  - @graphql-mesh/cli@0.100.6
  - @graphql-mesh/config@0.108.6
  - @graphql-mesh/types@0.104.5

## 1.6.10

### Patch Changes

- Updated dependencies
  [[`6b4c546`](https://github.com/ardatan/graphql-mesh/commit/6b4c5467285d502940316eb430c292e52fb928f2)]:
  - @graphql-mesh/types@0.104.4
  - @graphql-mesh/compose-cli@1.4.9
  - @graphql-mesh/cli@0.100.5
  - @graphql-mesh/config@0.108.5
  - @graphql-mesh/utils@0.104.4

## 1.6.9

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/compose-cli@1.4.8

## 1.6.8

### Patch Changes

- Updated dependencies
  [[`0af3d0c`](https://github.com/ardatan/graphql-mesh/commit/0af3d0c77a0226b4f2339ba46012b3e00c13e65c),
  [`0af3d0c`](https://github.com/ardatan/graphql-mesh/commit/0af3d0c77a0226b4f2339ba46012b3e00c13e65c),
  [`0af3d0c`](https://github.com/ardatan/graphql-mesh/commit/0af3d0c77a0226b4f2339ba46012b3e00c13e65c),
  [`0af3d0c`](https://github.com/ardatan/graphql-mesh/commit/0af3d0c77a0226b4f2339ba46012b3e00c13e65c)]:
  - @graphql-mesh/compose-cli@1.4.7
  - @graphql-mesh/config@0.108.4
  - @graphql-mesh/utils@0.104.3
  - @graphql-mesh/cli@0.100.4
  - @graphql-mesh/types@0.104.3

## 1.6.7

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/config@0.108.3
  - @graphql-mesh/cli@0.100.3

## 1.6.6

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/compose-cli@1.4.6

## 1.6.5

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/compose-cli@1.4.5

## 1.6.4

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/compose-cli@1.4.4

## 1.6.3

### Patch Changes

- Updated dependencies
  [[`1b5d072`](https://github.com/ardatan/graphql-mesh/commit/1b5d07211e2e67bc939f1def3d19c45a7a4eb28b)]:
  - @graphql-mesh/utils@0.104.2
  - @graphql-mesh/compose-cli@1.4.3
  - @graphql-mesh/cli@0.100.2
  - @graphql-mesh/config@0.108.2
  - @graphql-mesh/types@0.104.2

## 1.6.2

### Patch Changes

- Updated dependencies
  [[`c4ff7ee`](https://github.com/ardatan/graphql-mesh/commit/c4ff7eea336178bc78a10b706cae911083c5370d)]:
  - @graphql-mesh/compose-cli@1.4.2

## 1.6.1

### Patch Changes

- Updated dependencies
  [[`b6c083c`](https://github.com/ardatan/graphql-mesh/commit/b6c083ce9e9305874cf847246fefda3fe068e8b4),
  [`f416982`](https://github.com/ardatan/graphql-mesh/commit/f4169823bce2abf093bd53249d1d1208ea459a5d)]:
  - @graphql-mesh/utils@0.104.1
  - @graphql-mesh/compose-cli@1.4.1
  - @graphql-mesh/cli@0.100.1
  - @graphql-mesh/config@0.108.1
  - @graphql-mesh/types@0.104.1

## 1.6.0

### Patch Changes

- Updated dependencies
  [[`4528794`](https://github.com/ardatan/graphql-mesh/commit/45287948dbfbe07c3f60f9c36253099c549207d9),
  [`4528794`](https://github.com/ardatan/graphql-mesh/commit/45287948dbfbe07c3f60f9c36253099c549207d9)]:
  - @graphql-mesh/utils@0.104.0
  - @graphql-mesh/cli@0.100.0
  - @graphql-mesh/compose-cli@1.4.0
  - @graphql-mesh/config@0.108.0
  - @graphql-mesh/types@0.104.0

## 1.5.2

### Patch Changes

- Updated dependencies
  [[`903124f`](https://github.com/ardatan/graphql-mesh/commit/903124f8245a518aac50ef8d0eff2fef01a206f2)]:
  - @graphql-mesh/utils@0.103.21
  - @graphql-mesh/compose-cli@1.3.15
  - @graphql-mesh/cli@0.99.2
  - @graphql-mesh/config@0.107.2
  - @graphql-mesh/types@0.103.21

## 1.5.1

### Patch Changes

- Updated dependencies
  [[`3f5e0a1`](https://github.com/ardatan/graphql-mesh/commit/3f5e0a13c8a07bd68ec19e4da94f34030cc7d3dc),
  [`3f5e0a1`](https://github.com/ardatan/graphql-mesh/commit/3f5e0a13c8a07bd68ec19e4da94f34030cc7d3dc),
  [`3f5e0a1`](https://github.com/ardatan/graphql-mesh/commit/3f5e0a13c8a07bd68ec19e4da94f34030cc7d3dc)]:
  - @graphql-mesh/cli@0.99.1
  - @graphql-mesh/compose-cli@1.3.14
  - @graphql-mesh/utils@0.103.20
  - @graphql-mesh/config@0.107.1
  - @graphql-mesh/types@0.103.20

## 1.5.0

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/config@0.107.0
  - @graphql-mesh/cli@0.99.0

## 1.4.19

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/config@0.106.27
  - @graphql-mesh/cli@0.98.27

## 1.4.18

### Patch Changes

- Updated dependencies
  [[`d9cf1d3`](https://github.com/ardatan/graphql-mesh/commit/d9cf1d389c6d685a9d6cc50ff4be03380fd085f1)]:
  - @graphql-mesh/types@0.103.19
  - @graphql-mesh/compose-cli@1.3.13
  - @graphql-mesh/cli@0.98.26
  - @graphql-mesh/config@0.106.26
  - @graphql-mesh/utils@0.103.19

## 1.4.17

### Patch Changes

- Updated dependencies
  [[`ab0863b`](https://github.com/ardatan/graphql-mesh/commit/ab0863ba367552e4b1ced1063ae7cb3a5f81b3b2),
  [`ab0863b`](https://github.com/ardatan/graphql-mesh/commit/ab0863ba367552e4b1ced1063ae7cb3a5f81b3b2),
  [`ab0863b`](https://github.com/ardatan/graphql-mesh/commit/ab0863ba367552e4b1ced1063ae7cb3a5f81b3b2),
  [`ab0863b`](https://github.com/ardatan/graphql-mesh/commit/ab0863ba367552e4b1ced1063ae7cb3a5f81b3b2)]:
  - @graphql-mesh/cli@0.98.25
  - @graphql-mesh/compose-cli@1.3.12
  - @graphql-mesh/config@0.106.25
  - @graphql-mesh/utils@0.103.18
  - @graphql-mesh/types@0.103.18

## 1.4.16

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/cli@0.98.24
  - @graphql-mesh/config@0.106.24

## 1.4.15

### Patch Changes

- Updated dependencies
  [[`eee582a`](https://github.com/ardatan/graphql-mesh/commit/eee582a4cf78d8f7b0e303b522e6a97bd0ad4f2a)]:
  - @graphql-mesh/utils@0.103.17
  - @graphql-mesh/compose-cli@1.3.11
  - @graphql-mesh/cli@0.98.23
  - @graphql-mesh/config@0.106.23
  - @graphql-mesh/types@0.103.17

## 1.4.14

### Patch Changes

- Updated dependencies
  [[`b44f8b7`](https://github.com/ardatan/graphql-mesh/commit/b44f8b7a413c8adb213b22fb8a243ca6aa06d2bd)]:
  - @graphql-mesh/config@0.106.22
  - @graphql-mesh/types@0.103.16
  - @graphql-mesh/utils@0.103.16
  - @graphql-mesh/compose-cli@1.3.10
  - @graphql-mesh/cli@0.98.22

## 1.4.13

### Patch Changes

- Updated dependencies
  [[`b5c05c4`](https://github.com/ardatan/graphql-mesh/commit/b5c05c4c5862525c76d69e8c166e71378f69bda0)]:
  - @graphql-mesh/types@0.103.15
  - @graphql-mesh/compose-cli@1.3.9
  - @graphql-mesh/cli@0.98.21
  - @graphql-mesh/config@0.106.21
  - @graphql-mesh/utils@0.103.15

## 1.4.12

### Patch Changes

- Updated dependencies
  [[`fc44a1e`](https://github.com/ardatan/graphql-mesh/commit/fc44a1e66c8bc8f27dc7e5e642031d17d75c0db8)]:
  - @graphql-mesh/types@0.103.14
  - @graphql-mesh/compose-cli@1.3.8
  - @graphql-mesh/cli@0.98.20
  - @graphql-mesh/config@0.106.20
  - @graphql-mesh/utils@0.103.14

## 1.4.11

### Patch Changes

- Updated dependencies
  [[`ce5e094`](https://github.com/ardatan/graphql-mesh/commit/ce5e0941e5a9445a0844d7225cf950a813011e9a),
  [`ce5e094`](https://github.com/ardatan/graphql-mesh/commit/ce5e0941e5a9445a0844d7225cf950a813011e9a),
  [`ce5e094`](https://github.com/ardatan/graphql-mesh/commit/ce5e0941e5a9445a0844d7225cf950a813011e9a),
  [`ce5e094`](https://github.com/ardatan/graphql-mesh/commit/ce5e0941e5a9445a0844d7225cf950a813011e9a),
  [`ce5e094`](https://github.com/ardatan/graphql-mesh/commit/ce5e0941e5a9445a0844d7225cf950a813011e9a)]:
  - @graphql-mesh/cli@0.98.19
  - @graphql-mesh/compose-cli@1.3.7
  - @graphql-mesh/config@0.106.19
  - @graphql-mesh/types@0.103.13
  - @graphql-mesh/utils@0.103.13

## 1.4.10

### Patch Changes

- Updated dependencies
  [[`25d9ea7`](https://github.com/ardatan/graphql-mesh/commit/25d9ea7fdd22c30425b9364237702a2a3e263e83),
  [`5180b06`](https://github.com/ardatan/graphql-mesh/commit/5180b068568042e764558a19194b8bae69354fe2),
  [`c54e361`](https://github.com/ardatan/graphql-mesh/commit/c54e36110256541e03380b0d537085848169116b)]:
  - @graphql-mesh/cli@0.98.18
  - @graphql-mesh/utils@0.103.12
  - @graphql-mesh/types@0.103.12
  - @graphql-mesh/config@0.106.18
  - @graphql-mesh/compose-cli@1.3.6

## 1.4.9

### Patch Changes

- Updated dependencies
  [[`3fc1f3e`](https://github.com/ardatan/graphql-mesh/commit/3fc1f3e046c02107d7fecf367756c7196fbe6ce1),
  [`4011203`](https://github.com/ardatan/graphql-mesh/commit/40112034a2e248eda94883a39a3f8682189f4288)]:
  - @graphql-mesh/types@0.103.11
  - @graphql-mesh/utils@0.103.11
  - @graphql-mesh/compose-cli@1.3.5
  - @graphql-mesh/cli@0.98.17
  - @graphql-mesh/config@0.106.17

## 1.4.8

### Patch Changes

- Updated dependencies
  [[`36dc08b`](https://github.com/ardatan/graphql-mesh/commit/36dc08b0fd06a65301d3b10b3403cd90e40f5ee1),
  [`bbb68a5`](https://github.com/ardatan/graphql-mesh/commit/bbb68a508bde65b3ccd59bfd19aa4aa6d8e0a6e6)]:
  - @graphql-mesh/compose-cli@1.3.4
  - @graphql-mesh/cli@0.98.16
  - @graphql-mesh/config@0.106.16

## 1.4.7

### Patch Changes

- Updated dependencies
  [[`b750a41`](https://github.com/ardatan/graphql-mesh/commit/b750a410c082d64a04f21023790f2ff2c46f5eb9)]:
  - @graphql-mesh/utils@0.103.10
  - @graphql-mesh/compose-cli@1.3.3
  - @graphql-mesh/cli@0.98.15
  - @graphql-mesh/config@0.106.15
  - @graphql-mesh/types@0.103.10

## 1.4.6

### Patch Changes

- Updated dependencies
  [[`6991fe3`](https://github.com/ardatan/graphql-mesh/commit/6991fe321181dba401e081d26d268e1d2d346ed6)]:
  - @graphql-mesh/config@0.106.14
  - @graphql-mesh/cli@0.98.14

## 1.4.5

### Patch Changes

- Updated dependencies
  [[`10ba2c4`](https://github.com/ardatan/graphql-mesh/commit/10ba2c42549dacff9c4e6be87ee50b608be62ddc)]:
  - @graphql-mesh/config@0.106.13
  - @graphql-mesh/utils@0.103.9
  - @graphql-mesh/cli@0.98.13
  - @graphql-mesh/compose-cli@1.3.2
  - @graphql-mesh/types@0.103.9

## 1.4.4

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/config@0.106.12
  - @graphql-mesh/cli@0.98.12

## 1.4.3

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/config@0.106.11
  - @graphql-mesh/cli@0.98.11

## 1.4.2

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/config@0.106.10
  - @graphql-mesh/cli@0.98.10

## 1.4.1

### Patch Changes

- Updated dependencies
  [[`93fb364`](https://github.com/ardatan/graphql-mesh/commit/93fb3643d90c52084725d79b586ace8ecd570911),
  [`93fb364`](https://github.com/ardatan/graphql-mesh/commit/93fb3643d90c52084725d79b586ace8ecd570911)]:
  - @graphql-mesh/compose-cli@1.3.1
  - @graphql-mesh/config@0.106.9
  - @graphql-mesh/cli@0.98.9
  - @graphql-mesh/utils@0.103.8
  - @graphql-mesh/types@0.103.8

## 1.4.0

### Patch Changes

- Updated dependencies
  [[`1a7adbf`](https://github.com/ardatan/graphql-mesh/commit/1a7adbf28f126c0fc8ba834f8a7db886f7fba876),
  [`1a7adbf`](https://github.com/ardatan/graphql-mesh/commit/1a7adbf28f126c0fc8ba834f8a7db886f7fba876)]:
  - @graphql-mesh/compose-cli@1.3.0
  - @graphql-mesh/config@0.106.8
  - @graphql-mesh/cli@0.98.8
  - @graphql-mesh/types@0.103.7
  - @graphql-mesh/utils@0.103.7

## 1.3.14

### Patch Changes

- Updated dependencies
  [[`979530c`](https://github.com/ardatan/graphql-mesh/commit/979530c8ca5b6085ed0228911b9e820a5519b1f9)]:
  - @graphql-mesh/compose-cli@1.2.14

## 1.3.13

### Patch Changes

- [#8092](https://github.com/ardatan/graphql-mesh/pull/8092)
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Added dependency [`tslib@^2.4.0` ↗︎](https://www.npmjs.com/package/tslib/v/2.4.0) (to
    `dependencies`)
  - Removed dependency [`tslib@^2.4.0` ↗︎](https://www.npmjs.com/package/tslib/v/2.4.0) (from
    `peerDependencies`)
- Updated dependencies
  [[`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9),
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9),
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9),
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9)]:
  - @graphql-mesh/compose-cli@1.2.13
  - @graphql-mesh/config@0.106.7
  - @graphql-mesh/types@0.103.6
  - @graphql-mesh/utils@0.103.6
  - @graphql-mesh/cli@0.98.7

## 1.3.12

### Patch Changes

- Updated dependencies
  [[`8c11020`](https://github.com/ardatan/graphql-mesh/commit/8c11020e3abe249ff2b067002e7f4d97c2921598)]:
  - @graphql-mesh/compose-cli@1.2.12
  - @graphql-mesh/config@0.106.6
  - @graphql-mesh/cli@0.98.6

## 1.3.11

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/compose-cli@1.2.11

## 1.3.10

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/compose-cli@1.2.10

## 1.3.9

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/compose-cli@1.2.9

## 1.3.8

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/compose-cli@1.2.8

## 1.3.7

### Patch Changes

- Updated dependencies
  [[`9f9f6fe`](https://github.com/ardatan/graphql-mesh/commit/9f9f6fe61c74eaa6572866eddd97c348307107a8),
  [`e92d4f8`](https://github.com/ardatan/graphql-mesh/commit/e92d4f8201b68ff0468fc8f6943d73071e61615d),
  [`9f9f6fe`](https://github.com/ardatan/graphql-mesh/commit/9f9f6fe61c74eaa6572866eddd97c348307107a8)]:
  - @graphql-mesh/cli@0.98.5
  - @graphql-mesh/compose-cli@1.2.7
  - @graphql-mesh/utils@0.103.5
  - @graphql-mesh/config@0.106.5
  - @graphql-mesh/types@0.103.5

## 1.3.6

### Patch Changes

- Updated dependencies
  [[`8fcfe3f`](https://github.com/ardatan/graphql-mesh/commit/8fcfe3f78a0be53e3b474231bfe7ee0594e54f91)]:
  - @graphql-mesh/types@0.103.4
  - @graphql-mesh/compose-cli@1.2.6
  - @graphql-mesh/cli@0.98.4
  - @graphql-mesh/config@0.106.4
  - @graphql-mesh/utils@0.103.4

## 1.3.5

### Patch Changes

- Updated dependencies
  [[`6360755`](https://github.com/ardatan/graphql-mesh/commit/63607552017ed462c0555ad2e2ec6466c10d7ae4)]:
  - @graphql-mesh/utils@0.103.3
  - @graphql-mesh/cli@0.98.3
  - @graphql-mesh/config@0.106.3
  - @graphql-mesh/compose-cli@1.2.5
  - @graphql-mesh/types@0.103.3

## 1.3.4

### Patch Changes

- Updated dependencies
  [[`bfd8929`](https://github.com/ardatan/graphql-mesh/commit/bfd89297b0fe4dbdd0fecff8c35c316e874b9a56)]:
  - @graphql-mesh/utils@0.103.2
  - @graphql-mesh/cli@0.98.2
  - @graphql-mesh/config@0.106.2
  - @graphql-mesh/compose-cli@1.2.4
  - @graphql-mesh/types@0.103.2

## 1.3.3

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/compose-cli@1.2.3

## 1.3.2

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/compose-cli@1.2.2

## 1.3.1

### Patch Changes

- Updated dependencies
  [[`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac),
  [`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac),
  [`ffe8656`](https://github.com/ardatan/graphql-mesh/commit/ffe8656c05dc68f60c5abbddfb850938eb5bdae6),
  [`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac),
  [`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac),
  [`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac)]:
  - @graphql-mesh/cli@0.98.1
  - @graphql-mesh/compose-cli@1.2.1
  - @graphql-mesh/config@0.106.1
  - @graphql-mesh/types@0.103.1
  - @graphql-mesh/utils@0.103.1

## 1.3.0

### Patch Changes

- Updated dependencies
  [[`0e49907`](https://github.com/ardatan/graphql-mesh/commit/0e49907cf19d91fe40c28237aa79bd55742b371f),
  [`9873b33`](https://github.com/ardatan/graphql-mesh/commit/9873b33f0cc6c3b3a3c3dc1a0a1cb18c827b8722)]:
  - @graphql-mesh/utils@0.103.0
  - @graphql-mesh/compose-cli@1.2.0
  - @graphql-mesh/cli@0.98.0
  - @graphql-mesh/config@0.106.0
  - @graphql-mesh/types@0.103.0

## 1.2.4

### Patch Changes

- Updated dependencies
  [[`53b6870`](https://github.com/ardatan/graphql-mesh/commit/53b687064a8decec5a7458d73f9852c0629ae79f)]:
  - @graphql-mesh/compose-cli@1.1.9
  - @graphql-mesh/config@0.105.2
  - @graphql-mesh/cli@0.97.2
  - @graphql-mesh/types@0.102.13
  - @graphql-mesh/utils@0.102.13

## 1.2.3

### Patch Changes

- Updated dependencies
  [[`eee53b9`](https://github.com/ardatan/graphql-mesh/commit/eee53b9f455653166c39bca627b3261fbefe4eb7),
  [`eee53b9`](https://github.com/ardatan/graphql-mesh/commit/eee53b9f455653166c39bca627b3261fbefe4eb7),
  [`eee53b9`](https://github.com/ardatan/graphql-mesh/commit/eee53b9f455653166c39bca627b3261fbefe4eb7)]:
  - @graphql-mesh/compose-cli@1.1.8
  - @graphql-mesh/config@0.105.1
  - @graphql-mesh/utils@0.102.12
  - @graphql-mesh/cli@0.97.1
  - @graphql-mesh/types@0.102.12

## 1.2.2

### Patch Changes

- [`c365684`](https://github.com/ardatan/graphql-mesh/commit/c3656845e8f469c83410b8f57b11993a3f04facb)
  Thanks [@ardatan](https://github.com/ardatan)! - Fix for openapi support

## 1.2.1

### Patch Changes

- Updated dependencies
  [[`56e7b60`](https://github.com/ardatan/graphql-mesh/commit/56e7b602ec8a17b52127eecb3457cf16e6030ae9)]:
  - @graphql-mesh/compose-cli@1.1.7

## 1.2.0

### Patch Changes

- Updated dependencies
  [[`ac82d44`](https://github.com/ardatan/graphql-mesh/commit/ac82d4437b3fafd6eafb21d5470cc6bae8b7b482),
  [`ac82d44`](https://github.com/ardatan/graphql-mesh/commit/ac82d4437b3fafd6eafb21d5470cc6bae8b7b482)]:
  - @graphql-mesh/cli@0.97.0
  - @graphql-mesh/config@0.105.0

## 1.1.7

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/compose-cli@1.1.6
  - @graphql-mesh/cli@0.96.12

## 1.1.6

### Patch Changes

- Updated dependencies
  [[`e7d48d4`](https://github.com/ardatan/graphql-mesh/commit/e7d48d4299143a1ad078cf94d5dbcb65baaaec54)]:
  - @graphql-mesh/cli@0.96.11

## 1.1.5

### Patch Changes

- Updated dependencies
  [[`de41fc2`](https://github.com/ardatan/graphql-mesh/commit/de41fc2932433f8da35b9de9492720e6c8c100af),
  [`de41fc2`](https://github.com/ardatan/graphql-mesh/commit/de41fc2932433f8da35b9de9492720e6c8c100af)]:
  - @graphql-mesh/types@0.102.11
  - @graphql-mesh/utils@0.102.11
  - @graphql-mesh/compose-cli@1.1.5
  - @graphql-mesh/config@0.104.12
  - @graphql-mesh/cli@0.96.10

## 1.1.4

### Patch Changes

- Updated dependencies
  [[`997b81c`](https://github.com/ardatan/graphql-mesh/commit/997b81c8a5d28508057806b4f16eecc5b713cf71),
  [`997b81c`](https://github.com/ardatan/graphql-mesh/commit/997b81c8a5d28508057806b4f16eecc5b713cf71)]:
  - @graphql-mesh/types@0.102.10
  - @graphql-mesh/utils@0.102.10
  - @graphql-mesh/compose-cli@1.1.4
  - @graphql-mesh/config@0.104.11
  - @graphql-mesh/cli@0.96.9

## 1.1.3

### Patch Changes

- Updated dependencies
  [[`fad4d27`](https://github.com/ardatan/graphql-mesh/commit/fad4d27bfebb80a374c2041b86ffab509845effe)]:
  - @graphql-mesh/config@0.104.10
  - @graphql-mesh/utils@0.102.9
  - @graphql-mesh/compose-cli@1.1.3
  - @graphql-mesh/cli@0.96.8
  - @graphql-mesh/types@0.102.9

## 1.1.2

### Patch Changes

- Updated dependencies
  [[`518c42c`](https://github.com/ardatan/graphql-mesh/commit/518c42c5a2bee00e224df95c2beb758a28d1323c),
  [`518c42c`](https://github.com/ardatan/graphql-mesh/commit/518c42c5a2bee00e224df95c2beb758a28d1323c)]:
  - @graphql-mesh/types@0.102.8
  - @graphql-mesh/utils@0.102.8
  - @graphql-mesh/compose-cli@1.1.2
  - @graphql-mesh/config@0.104.9
  - @graphql-mesh/cli@0.96.7

## 1.1.1

### Patch Changes

- Updated dependencies
  [[`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be),
  [`0c789f3`](https://github.com/ardatan/graphql-mesh/commit/0c789f3e9764c9b1ca8418e33dfa0c11ade35efb),
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be),
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be),
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be),
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be)]:
  - @graphql-mesh/cli@0.96.6
  - @graphql-mesh/compose-cli@1.1.1
  - @graphql-mesh/config@0.104.8
  - @graphql-mesh/types@0.102.7
  - @graphql-mesh/utils@0.102.7

## 1.1.0

### Patch Changes

- Updated dependencies
  [[`c8b1309`](https://github.com/ardatan/graphql-mesh/commit/c8b1309a707c358dc446799a986c99e120767d0e)]:
  - @graphql-mesh/compose-cli@1.1.0

## 1.0.4

### Patch Changes

- Updated dependencies
  [[`bf588d3`](https://github.com/ardatan/graphql-mesh/commit/bf588d372c0078378aaa24beea2da794af7949e6),
  [`900e84c`](https://github.com/ardatan/graphql-mesh/commit/900e84c9846f84e84746860cf3f1c4724e64f377)]:
  - @graphql-mesh/utils@0.102.6
  - @graphql-mesh/cli@0.96.5
  - @graphql-mesh/compose-cli@1.0.4
  - @graphql-mesh/config@0.104.7
  - @graphql-mesh/types@0.102.6

## 1.0.3

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/compose-cli@1.0.3

## 1.0.2

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/compose-cli@1.0.2

## 1.0.1

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/compose-cli@1.0.1
  - @graphql-mesh/cli@0.96.4

## 1.0.0

### Patch Changes

- [#7626](https://github.com/ardatan/graphql-mesh/pull/7626)
  [`fd245f2`](https://github.com/ardatan/graphql-mesh/commit/fd245f2619346667038d3fcce9aa097994368815)
  Thanks [@ardatan](https://github.com/ardatan)! - Migration tool for v0

- Updated dependencies
  [[`fd245f2`](https://github.com/ardatan/graphql-mesh/commit/fd245f2619346667038d3fcce9aa097994368815),
  [`b822c26`](https://github.com/ardatan/graphql-mesh/commit/b822c268b0bab3a91b3ebeed3eca90a9810b5778)]:
  - @graphql-mesh/cli@0.96.3
  - @graphql-mesh/compose-cli@1.0.0
