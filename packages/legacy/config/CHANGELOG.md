# @graphql-mesh/config

## 0.112.0

### Minor Changes

- [#9745](https://github.com/ardatan/graphql-mesh/pull/9745)
  [`080bc57`](https://github.com/ardatan/graphql-mesh/commit/080bc575d7f964fb219a797f903e77783f90966d)
  Thanks [@ardatan](https://github.com/ardatan)! - See `.changeset/node22-yoga6-shared.md` for the
  shared platform breaking change (Node `>=22.18.0`, GraphQL `^16 || ^17`, Hive logger/pubsub,
  destroy-pubsub replaced by disposables, promise helpers).

  ## Motivation

  `resolveCache` passed `pubsub` (for destroy subscribers), `store`, `importFn`, and `logger` into
  every cache constructor. After caches dropped destroy-pubsub and never read `store`, those fields
  were dead. `resolveCustomFetch` also took an unused `cache` argument.

  ## What changed ()
  - `resolveCache` no longer passes `pubsub` or `store` (keeps `importFn` for file cache and `log`
    for redis/cfw-kv)
  - `resolveCustomFetch` no longer takes an unused `cache` argument
  - Logger/pubsub resolved from Hive packages; option naming uses `log`
  - Processed config may expose an `AsyncDisposableStack` for `getMesh` to own.
    Handler/transform/plugin constructors are still not given a `disposables` option (unchanged)

  ## How to migrate
  1. Regenerate Mesh artifacts / re-run config processing.
  2. Remove hand-written cache ctor fields `pubsub` / `store` / `logger` (use `log` where needed).

  #### Example

  ```ts
  import { findAndParseConfig } from '@graphql-mesh/config'
  import { getMesh } from '@graphql-mesh/runtime'

  const config = await findAndParseConfig()
  // before: MeshCache({ ..., pubsub, store, logger })
  // now: MeshCache({ ..., importFn, log })
  const mesh = await getMesh(config)
  await using _ = mesh
  ```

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
  [[`c472c2f`](https://github.com/ardatan/graphql-mesh/commit/c472c2f0f57655cefcafcd82ec448500895b982c),
  [`ba37943`](https://github.com/ardatan/graphql-mesh/commit/ba379435f3d5cf5fcaacde4ff97eccedf31806bd),
  [`105bac3`](https://github.com/ardatan/graphql-mesh/commit/105bac39fb28d52ea98a0f683d47b674149fdf5b),
  [`61da679`](https://github.com/ardatan/graphql-mesh/commit/61da679fc946374cbb6e18c9de1f4b158df9cc88),
  [`f9b41bc`](https://github.com/ardatan/graphql-mesh/commit/f9b41bc23325f130e39244b1748ba4e7eecd2b4f),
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
  [`c1aa88e`](https://github.com/ardatan/graphql-mesh/commit/c1aa88eda5339764dbcc7a347ae6e459a61ff2ca),
  [`a86eacb`](https://github.com/ardatan/graphql-mesh/commit/a86eacb12e47e8d343a771d5d27fbcb452070ca1),
  [`afe07c9`](https://github.com/ardatan/graphql-mesh/commit/afe07c9654cf75470d9acc594ccab28150d71e01)]:
  - @graphql-mesh/utils@0.108.0
  - @graphql-mesh/cross-helpers@0.4.19
  - @graphql-mesh/merger-bare@0.109.0
  - @graphql-mesh/merger-stitching@0.109.0
  - @graphql-mesh/runtime@0.110.0
  - @graphql-mesh/store@0.108.0
  - @graphql-mesh/types@0.108.0
  - @graphql-mesh/cache-localforage@0.109.0

## 0.111.3

### Patch Changes

- [#9682](https://github.com/ardatan/graphql-mesh/pull/9682)
  [`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^12.0.4` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/12.0.4)
    (from `^12.0.3`, in `dependencies`)
- Updated dependencies
  [[`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248),
  [`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248),
  [`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248),
  [`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248),
  [`f9cf22a`](https://github.com/ardatan/graphql-mesh/commit/f9cf22a61d52b5c9913df44781b376f657f7eebe),
  [`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248),
  [`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248),
  [`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248)]:
  - @graphql-mesh/cross-helpers@0.4.18
  - @graphql-mesh/merger-bare@0.108.3
  - @graphql-mesh/merger-stitching@0.108.3
  - @graphql-mesh/runtime@0.109.3
  - @graphql-mesh/store@0.107.3
  - @graphql-mesh/types@0.107.3
  - @graphql-mesh/utils@0.107.3
  - @graphql-mesh/cache-localforage@0.108.3

## 0.111.2

### Patch Changes

- [#9678](https://github.com/ardatan/graphql-mesh/pull/9678)
  [`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/code-file-loader@^8.1.41` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/8.1.41)
    (from `^8.1.36`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@^8.1.22` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/8.1.22)
    (from `^8.1.18`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@^8.1.19` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/8.1.19)
    (from `^8.1.15`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@^12.0.3` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/12.0.3)
    (from `^11.2.2`, in `dependencies`)
- Updated dependencies
  [[`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c),
  [`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c),
  [`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c),
  [`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c),
  [`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c),
  [`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c),
  [`58d3ab4`](https://github.com/ardatan/graphql-mesh/commit/58d3ab475a455ba4c924e07add6859b388783474),
  [`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c)]:
  - @graphql-mesh/cross-helpers@0.4.17
  - @graphql-mesh/merger-bare@0.108.2
  - @graphql-mesh/merger-stitching@0.108.2
  - @graphql-mesh/runtime@0.109.2
  - @graphql-mesh/store@0.107.2
  - @graphql-mesh/types@0.107.2
  - @graphql-mesh/utils@0.107.2
  - @graphql-mesh/cache-localforage@0.108.2

## 0.111.1

### Patch Changes

- Updated dependencies
  [[`c7f0f3f`](https://github.com/ardatan/graphql-mesh/commit/c7f0f3f264a2f50d2b949b1bff2c8af44b38465d),
  [`c7f0f3f`](https://github.com/ardatan/graphql-mesh/commit/c7f0f3f264a2f50d2b949b1bff2c8af44b38465d)]:
  - @graphql-mesh/types@0.107.1
  - @graphql-mesh/cache-localforage@0.108.1
  - @graphql-mesh/merger-bare@0.108.1
  - @graphql-mesh/merger-stitching@0.108.1
  - @graphql-mesh/runtime@0.109.1
  - @graphql-mesh/store@0.107.1
  - @graphql-mesh/utils@0.107.1

## 0.111.0

### Patch Changes

- Updated dependencies
  [[`ab73b38`](https://github.com/ardatan/graphql-mesh/commit/ab73b383c4ef294891dda6c9c8598a9651494762),
  [`51b15f4`](https://github.com/ardatan/graphql-mesh/commit/51b15f445e07c8f8d892e0a21f0ae5b638ada74e)]:
  - @graphql-mesh/types@0.107.0
  - @graphql-mesh/cache-localforage@0.108.0
  - @graphql-mesh/merger-bare@0.108.0
  - @graphql-mesh/merger-stitching@0.108.0
  - @graphql-mesh/runtime@0.109.0
  - @graphql-mesh/store@0.107.0
  - @graphql-mesh/utils@0.107.0

## 0.110.0

### Patch Changes

- [#9609](https://github.com/ardatan/graphql-mesh/pull/9609)
  [`07c7b8e`](https://github.com/ardatan/graphql-mesh/commit/07c7b8eb16138131aaa08e56adf577528874cc40)
  Thanks [@ardatan](https://github.com/ardatan)! - Batched `@resolveTo` joins can now match results
  to keys by a field on each result (`valueKeyField`), instead of assuming the upstream returns one
  row per key in request order. Use this for collection-style sources (Strapi filters, Hasura
  `where`, SQL `IN (...)`, and similar) that return rows in their own order, skip missing keys, or
  return multiple rows per key.

  Example:

  ```graphql
  extend type SearchResult {
    products: [Product!]!
      @resolveTo(
        sourceName: "Products"
        sourceTypeName: "Query"
        sourceFieldName: "productsBySkus"
        keyField: "sku"
        keysArg: "skus"
        valueKeyField: "sku"
      )
  }
  ```

  Docs:
  [Schema Extensions → Matching results by a field (`valueKeyField`)](https://the-guild.dev/graphql/mesh/v1/schema-extensions#matching-results-by-a-field-valuekeyfield)

- Updated dependencies
  [[`a7cbeef`](https://github.com/ardatan/graphql-mesh/commit/a7cbeef58ddea00c8f55630f943bbe8ea19bba26),
  [`e148b13`](https://github.com/ardatan/graphql-mesh/commit/e148b13d083683ed0f2589b23b8174b87a48d78e),
  [`07c7b8e`](https://github.com/ardatan/graphql-mesh/commit/07c7b8eb16138131aaa08e56adf577528874cc40)]:
  - @graphql-mesh/utils@0.106.0
  - @graphql-mesh/types@0.106.0
  - @graphql-mesh/cache-localforage@0.107.0
  - @graphql-mesh/merger-bare@0.107.0
  - @graphql-mesh/merger-stitching@0.107.0
  - @graphql-mesh/runtime@0.108.0
  - @graphql-mesh/store@0.106.0

## 0.109.1

### Patch Changes

- [#9586](https://github.com/ardatan/graphql-mesh/pull/9586)
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/code-file-loader@^8.1.36` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/8.1.36)
    (from `^8.1.34`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@^8.1.18` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/8.1.18)
    (from `^8.1.16`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@^8.1.15` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/8.1.15)
    (from `^8.1.13`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@^11.2.2` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.2.2)
    (from `^11.2.0`, in `dependencies`)
- Updated dependencies
  [[`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08),
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08),
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08),
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08),
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08),
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08),
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08)]:
  - @graphql-mesh/cross-helpers@0.4.16
  - @graphql-mesh/merger-bare@0.106.1
  - @graphql-mesh/merger-stitching@0.106.1
  - @graphql-mesh/runtime@0.107.1
  - @graphql-mesh/store@0.105.1
  - @graphql-mesh/types@0.105.1
  - @graphql-mesh/utils@0.105.1
  - @graphql-mesh/cache-localforage@0.106.1

## 0.109.0

### Patch Changes

- Updated dependencies
  [[`b7def27`](https://github.com/ardatan/graphql-mesh/commit/b7def2769c68ce62b3c54c1b7282c3941715f94f)]:
  - @graphql-mesh/types@0.105.0
  - @graphql-mesh/cache-localforage@0.106.0
  - @graphql-mesh/merger-bare@0.106.0
  - @graphql-mesh/merger-stitching@0.106.0
  - @graphql-mesh/runtime@0.107.0
  - @graphql-mesh/store@0.105.0
  - @graphql-mesh/utils@0.105.0

## 0.108.46

### Patch Changes

- [#9465](https://github.com/ardatan/graphql-mesh/pull/9465)
  [`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9)
  Thanks [@zcag](https://github.com/zcag)! - dependencies updates:
  - Updated dependency
    [`@graphql-mesh/cache-localforage@^0.105.38` ↗︎](https://www.npmjs.com/package/@graphql-mesh/cache-localforage/v/0.105.38)
    (from `^0.105.37`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/merger-bare@^0.105.39` ↗︎](https://www.npmjs.com/package/@graphql-mesh/merger-bare/v/0.105.39)
    (from `^0.105.38`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/merger-stitching@^0.105.39` ↗︎](https://www.npmjs.com/package/@graphql-mesh/merger-stitching/v/0.105.39)
    (from `^0.105.38`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/runtime@^0.106.39` ↗︎](https://www.npmjs.com/package/@graphql-mesh/runtime/v/0.106.39)
    (from `^0.106.38`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/store@^0.104.39` ↗︎](https://www.npmjs.com/package/@graphql-mesh/store/v/0.104.39)
    (from `^0.104.38`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/types@^0.104.29` ↗︎](https://www.npmjs.com/package/@graphql-mesh/types/v/0.104.29)
    (from `^0.104.28`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/utils@^0.104.37` ↗︎](https://www.npmjs.com/package/@graphql-mesh/utils/v/0.104.37)
    (from `^0.104.36`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/code-file-loader@^8.1.33` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/8.1.33)
    (from `^8.1.31`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@^8.1.15` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/8.1.15)
    (from `^8.1.13`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@^8.1.11` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/8.1.11)
    (from `^8.1.9`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@^11.1.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.1.1)
    (from `^11.1.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-yoga/plugin-persisted-operations@^3.21.2` ↗︎](https://www.npmjs.com/package/@graphql-yoga/plugin-persisted-operations/v/3.21.2)
    (from `^3.21.0`, in `dependencies`)
  - Updated dependency
    [`graphql-yoga@^5.21.2` ↗︎](https://www.npmjs.com/package/graphql-yoga/v/5.21.2) (from `^5.21.0`,
    in `dependencies`)

- [#9527](https://github.com/ardatan/graphql-mesh/pull/9527)
  [`59a2e76`](https://github.com/ardatan/graphql-mesh/commit/59a2e76f34757a4688705bd63be59e2945b2c6ad)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-yoga/plugin-persisted-operations@^3.21.2` ↗︎](https://www.npmjs.com/package/@graphql-yoga/plugin-persisted-operations/v/3.21.2)
    (from `^3.21.0`, in `dependencies`)
  - Updated dependency
    [`graphql-yoga@^5.21.2` ↗︎](https://www.npmjs.com/package/graphql-yoga/v/5.21.2) (from `^5.21.0`,
    in `dependencies`)

- [#9530](https://github.com/ardatan/graphql-mesh/pull/9530)
  [`6282a71`](https://github.com/ardatan/graphql-mesh/commit/6282a71a56fe3d640e8d84f3459ad2ad7ab1edad)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/code-file-loader@^8.1.33` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/8.1.33)
    (from `^8.1.32`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@^8.1.15` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/8.1.15)
    (from `^8.1.14`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@^8.1.11` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/8.1.11)
    (from `^8.1.10`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@^11.1.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.1.1)
    (from `^11.1.0`, in `dependencies`)

- [#9547](https://github.com/ardatan/graphql-mesh/pull/9547)
  [`b28d9ec`](https://github.com/ardatan/graphql-mesh/commit/b28d9ec67ace89503fda762049b09111409b43bd)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/code-file-loader@^8.1.34` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/8.1.34)
    (from `^8.1.33`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@^8.1.16` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/8.1.16)
    (from `^8.1.15`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@^8.1.13` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/8.1.13)
    (from `^8.1.11`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@^11.2.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.2.0)
    (from `^11.1.1`, in `dependencies`)
- Updated dependencies
  [[`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9),
  [`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9),
  [`6282a71`](https://github.com/ardatan/graphql-mesh/commit/6282a71a56fe3d640e8d84f3459ad2ad7ab1edad),
  [`b28d9ec`](https://github.com/ardatan/graphql-mesh/commit/b28d9ec67ace89503fda762049b09111409b43bd),
  [`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9),
  [`6282a71`](https://github.com/ardatan/graphql-mesh/commit/6282a71a56fe3d640e8d84f3459ad2ad7ab1edad),
  [`b28d9ec`](https://github.com/ardatan/graphql-mesh/commit/b28d9ec67ace89503fda762049b09111409b43bd),
  [`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9),
  [`6282a71`](https://github.com/ardatan/graphql-mesh/commit/6282a71a56fe3d640e8d84f3459ad2ad7ab1edad),
  [`b28d9ec`](https://github.com/ardatan/graphql-mesh/commit/b28d9ec67ace89503fda762049b09111409b43bd),
  [`1b0e3c4`](https://github.com/ardatan/graphql-mesh/commit/1b0e3c4dd5dcf46fa241f87322be368a9fba195a),
  [`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9),
  [`4c9c526`](https://github.com/ardatan/graphql-mesh/commit/4c9c52628b34cd3fa276366d5b7498e7d51fb4ed),
  [`6282a71`](https://github.com/ardatan/graphql-mesh/commit/6282a71a56fe3d640e8d84f3459ad2ad7ab1edad),
  [`b28d9ec`](https://github.com/ardatan/graphql-mesh/commit/b28d9ec67ace89503fda762049b09111409b43bd),
  [`1b0e3c4`](https://github.com/ardatan/graphql-mesh/commit/1b0e3c4dd5dcf46fa241f87322be368a9fba195a),
  [`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9),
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
  - @graphql-mesh/cache-localforage@0.105.39
  - @graphql-mesh/cross-helpers@0.4.15
  - @graphql-mesh/merger-bare@0.105.40
  - @graphql-mesh/merger-stitching@0.105.40
  - @graphql-mesh/runtime@0.106.40
  - @graphql-mesh/store@0.104.40
  - @graphql-mesh/types@0.104.30
  - @graphql-mesh/utils@0.104.38

## 0.108.45

### Patch Changes

- [#9470](https://github.com/ardatan/graphql-mesh/pull/9470)
  [`1da4b45`](https://github.com/ardatan/graphql-mesh/commit/1da4b4592fb8611c90004419a4362fefac51d63f)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/code-file-loader@^8.1.32` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/8.1.32)
    (from `^8.1.31`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@^8.1.14` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/8.1.14)
    (from `^8.1.13`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@^8.1.10` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/8.1.10)
    (from `^8.1.9`, in `dependencies`)
- Updated dependencies
  [[`1da4b45`](https://github.com/ardatan/graphql-mesh/commit/1da4b4592fb8611c90004419a4362fefac51d63f),
  [`1da4b45`](https://github.com/ardatan/graphql-mesh/commit/1da4b4592fb8611c90004419a4362fefac51d63f),
  [`fa18e2d`](https://github.com/ardatan/graphql-mesh/commit/fa18e2dcb672c844274c6a0bef62a2f548402cfa),
  [`1da4b45`](https://github.com/ardatan/graphql-mesh/commit/1da4b4592fb8611c90004419a4362fefac51d63f),
  [`fa18e2d`](https://github.com/ardatan/graphql-mesh/commit/fa18e2dcb672c844274c6a0bef62a2f548402cfa),
  [`0b0b74c`](https://github.com/ardatan/graphql-mesh/commit/0b0b74cf7691315aa86d16b644c5a523c147d44c),
  [`1da4b45`](https://github.com/ardatan/graphql-mesh/commit/1da4b4592fb8611c90004419a4362fefac51d63f),
  [`fa18e2d`](https://github.com/ardatan/graphql-mesh/commit/fa18e2dcb672c844274c6a0bef62a2f548402cfa),
  [`1da4b45`](https://github.com/ardatan/graphql-mesh/commit/1da4b4592fb8611c90004419a4362fefac51d63f),
  [`fa18e2d`](https://github.com/ardatan/graphql-mesh/commit/fa18e2dcb672c844274c6a0bef62a2f548402cfa),
  [`7cfc2a0`](https://github.com/ardatan/graphql-mesh/commit/7cfc2a0a04407313b464420851ebee0a40bbc2d3)]:
  - @graphql-mesh/merger-bare@0.105.39
  - @graphql-mesh/merger-stitching@0.105.39
  - @graphql-mesh/runtime@0.106.39
  - @graphql-mesh/store@0.104.39
  - @graphql-mesh/types@0.104.29
  - @graphql-mesh/utils@0.104.37
  - @graphql-mesh/cache-localforage@0.105.38

## 0.108.44

### Patch Changes

- [#9446](https://github.com/ardatan/graphql-mesh/pull/9446)
  [`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^11.1.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.1.0)
    (from `^11.0.1`, in `dependencies`)
- Updated dependencies
  [[`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4),
  [`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4),
  [`8c7b764`](https://github.com/ardatan/graphql-mesh/commit/8c7b764dbd84356244f6e84dc36b7a3c1fc37a71),
  [`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4),
  [`8c7b764`](https://github.com/ardatan/graphql-mesh/commit/8c7b764dbd84356244f6e84dc36b7a3c1fc37a71),
  [`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4),
  [`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4),
  [`8c7b764`](https://github.com/ardatan/graphql-mesh/commit/8c7b764dbd84356244f6e84dc36b7a3c1fc37a71),
  [`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4),
  [`8c7b764`](https://github.com/ardatan/graphql-mesh/commit/8c7b764dbd84356244f6e84dc36b7a3c1fc37a71),
  [`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4),
  [`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4)]:
  - @graphql-mesh/cross-helpers@0.4.14
  - @graphql-mesh/merger-bare@0.105.38
  - @graphql-mesh/merger-stitching@0.105.38
  - @graphql-mesh/runtime@0.106.38
  - @graphql-mesh/store@0.104.38
  - @graphql-mesh/types@0.104.28
  - @graphql-mesh/utils@0.104.36
  - @graphql-mesh/cache-localforage@0.105.37

## 0.108.43

### Patch Changes

- [#9406](https://github.com/ardatan/graphql-mesh/pull/9406)
  [`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/code-file-loader@^8.1.31` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/8.1.31)
    (from `^8.1.30`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@^8.1.13` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/8.1.13)
    (from `^8.1.12`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@^8.1.9` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/8.1.9)
    (from `^8.1.8`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@^11.0.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.0.1)
    (from `^11.0.0`, in `dependencies`)
- Updated dependencies
  [[`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5),
  [`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5),
  [`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5),
  [`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5),
  [`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5),
  [`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5),
  [`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5)]:
  - @graphql-mesh/cross-helpers@0.4.13
  - @graphql-mesh/merger-bare@0.105.37
  - @graphql-mesh/merger-stitching@0.105.37
  - @graphql-mesh/runtime@0.106.37
  - @graphql-mesh/store@0.104.37
  - @graphql-mesh/types@0.104.27
  - @graphql-mesh/utils@0.104.35
  - @graphql-mesh/cache-localforage@0.105.36

## 0.108.42

### Patch Changes

- [#9396](https://github.com/ardatan/graphql-mesh/pull/9396)
  [`5904514`](https://github.com/ardatan/graphql-mesh/commit/5904514273b0d29fc4581bbddf082b392175640a)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-yoga/plugin-persisted-operations@^3.21.0` ↗︎](https://www.npmjs.com/package/@graphql-yoga/plugin-persisted-operations/v/3.21.0)
    (from `^3.20.0`, in `dependencies`)
  - Updated dependency
    [`graphql-yoga@^5.21.0` ↗︎](https://www.npmjs.com/package/graphql-yoga/v/5.21.0) (from `^5.20.0`,
    in `dependencies`)

## 0.108.41

### Patch Changes

- [#9390](https://github.com/ardatan/graphql-mesh/pull/9390)
  [`d874091`](https://github.com/ardatan/graphql-mesh/commit/d874091f0711ef7cb376b3f121d891911a2ca52b)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-yoga/plugin-persisted-operations@^3.20.0` ↗︎](https://www.npmjs.com/package/@graphql-yoga/plugin-persisted-operations/v/3.20.0)
    (from `^3.19.0`, in `dependencies`)
  - Updated dependency
    [`graphql-yoga@^5.20.0` ↗︎](https://www.npmjs.com/package/graphql-yoga/v/5.20.0) (from `^5.19.0`,
    in `dependencies`)

## 0.108.40

### Patch Changes

- [#9386](https://github.com/ardatan/graphql-mesh/pull/9386)
  [`efd48d3`](https://github.com/ardatan/graphql-mesh/commit/efd48d3e994b4db8415bc3eaf929bfbc40d80983)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-yoga/plugin-persisted-operations@^3.19.0` ↗︎](https://www.npmjs.com/package/@graphql-yoga/plugin-persisted-operations/v/3.19.0)
    (from `^3.18.1`, in `dependencies`)
  - Updated dependency
    [`graphql-yoga@^5.19.0` ↗︎](https://www.npmjs.com/package/graphql-yoga/v/5.19.0) (from `^5.18.1`,
    in `dependencies`)

- [#9389](https://github.com/ardatan/graphql-mesh/pull/9389)
  [`95a2d10`](https://github.com/ardatan/graphql-mesh/commit/95a2d10aa98bf5818debb7e1a21d493cea6dada2)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/code-file-loader@^8.1.30` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/8.1.30)
    (from `^8.1.28`, in `dependencies`)
- Updated dependencies
  [[`95a2d10`](https://github.com/ardatan/graphql-mesh/commit/95a2d10aa98bf5818debb7e1a21d493cea6dada2),
  [`95a2d10`](https://github.com/ardatan/graphql-mesh/commit/95a2d10aa98bf5818debb7e1a21d493cea6dada2),
  [`95a2d10`](https://github.com/ardatan/graphql-mesh/commit/95a2d10aa98bf5818debb7e1a21d493cea6dada2),
  [`95a2d10`](https://github.com/ardatan/graphql-mesh/commit/95a2d10aa98bf5818debb7e1a21d493cea6dada2)]:
  - @graphql-mesh/merger-stitching@0.105.36
  - @graphql-mesh/runtime@0.106.36
  - @graphql-mesh/types@0.104.26
  - @graphql-mesh/utils@0.104.34
  - @graphql-mesh/merger-bare@0.105.36
  - @graphql-mesh/cache-localforage@0.105.35
  - @graphql-mesh/store@0.104.36

## 0.108.39

### Patch Changes

- Updated dependencies
  [[`46d8eed`](https://github.com/ardatan/graphql-mesh/commit/46d8eed3af7a7531e744da1d6b3449c332e3abb1)]:
  - @graphql-mesh/utils@0.104.33
  - @graphql-mesh/cache-localforage@0.105.34
  - @graphql-mesh/merger-bare@0.105.35
  - @graphql-mesh/merger-stitching@0.105.35
  - @graphql-mesh/runtime@0.106.35
  - @graphql-mesh/store@0.104.35

## 0.108.38

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.34
  - @graphql-mesh/utils@0.104.32
  - @graphql-mesh/cache-localforage@0.105.33
  - @graphql-mesh/merger-bare@0.105.34
  - @graphql-mesh/merger-stitching@0.105.34
  - @graphql-mesh/store@0.104.34

## 0.108.37

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.33
  - @graphql-mesh/utils@0.104.31
  - @graphql-mesh/cache-localforage@0.105.32
  - @graphql-mesh/merger-bare@0.105.33
  - @graphql-mesh/merger-stitching@0.105.33
  - @graphql-mesh/store@0.104.33

## 0.108.36

### Patch Changes

- Updated dependencies
  [[`3ad6a00`](https://github.com/ardatan/graphql-mesh/commit/3ad6a005a9daa1f93a4286dc3d240acd1059f53f)]:
  - @graphql-mesh/merger-bare@0.105.32
  - @graphql-mesh/runtime@0.106.32
  - @graphql-mesh/utils@0.104.30
  - @graphql-mesh/cache-localforage@0.105.31
  - @graphql-mesh/merger-stitching@0.105.32
  - @graphql-mesh/store@0.104.32

## 0.108.35

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.31
  - @graphql-mesh/utils@0.104.29
  - @graphql-mesh/cache-localforage@0.105.30
  - @graphql-mesh/merger-bare@0.105.31
  - @graphql-mesh/merger-stitching@0.105.31
  - @graphql-mesh/store@0.104.31

## 0.108.34

### Patch Changes

- Updated dependencies
  [[`300aea0`](https://github.com/ardatan/graphql-mesh/commit/300aea0f32edb9da7a13562fbec35bf31fb40a91),
  [`300aea0`](https://github.com/ardatan/graphql-mesh/commit/300aea0f32edb9da7a13562fbec35bf31fb40a91),
  [`300aea0`](https://github.com/ardatan/graphql-mesh/commit/300aea0f32edb9da7a13562fbec35bf31fb40a91),
  [`300aea0`](https://github.com/ardatan/graphql-mesh/commit/300aea0f32edb9da7a13562fbec35bf31fb40a91)]:
  - @graphql-mesh/merger-stitching@0.105.30
  - @graphql-mesh/runtime@0.106.30
  - @graphql-mesh/types@0.104.25
  - @graphql-mesh/utils@0.104.28
  - @graphql-mesh/merger-bare@0.105.30
  - @graphql-mesh/cache-localforage@0.105.29
  - @graphql-mesh/store@0.104.30

## 0.108.33

### Patch Changes

- Updated dependencies
  [[`2c80833`](https://github.com/ardatan/graphql-mesh/commit/2c80833a1a11531aa37d35f9e64d9e97e1c6d728),
  [`2c80833`](https://github.com/ardatan/graphql-mesh/commit/2c80833a1a11531aa37d35f9e64d9e97e1c6d728),
  [`2c80833`](https://github.com/ardatan/graphql-mesh/commit/2c80833a1a11531aa37d35f9e64d9e97e1c6d728),
  [`2c80833`](https://github.com/ardatan/graphql-mesh/commit/2c80833a1a11531aa37d35f9e64d9e97e1c6d728)]:
  - @graphql-mesh/merger-stitching@0.105.29
  - @graphql-mesh/runtime@0.106.29
  - @graphql-mesh/types@0.104.24
  - @graphql-mesh/utils@0.104.27
  - @graphql-mesh/merger-bare@0.105.29
  - @graphql-mesh/cache-localforage@0.105.28
  - @graphql-mesh/store@0.104.29

## 0.108.32

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.28
  - @graphql-mesh/utils@0.104.26
  - @graphql-mesh/cache-localforage@0.105.27
  - @graphql-mesh/merger-bare@0.105.28
  - @graphql-mesh/merger-stitching@0.105.28
  - @graphql-mesh/store@0.104.28

## 0.108.31

### Patch Changes

- [#9285](https://github.com/ardatan/graphql-mesh/pull/9285)
  [`bf8c904`](https://github.com/ardatan/graphql-mesh/commit/bf8c90428614f9753e705ab6e315b15317db2f9e)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-yoga/plugin-persisted-operations@^3.18.1` ↗︎](https://www.npmjs.com/package/@graphql-yoga/plugin-persisted-operations/v/3.18.1)
    (from `^3.18.0`, in `dependencies`)
  - Updated dependency
    [`graphql-yoga@^5.18.1` ↗︎](https://www.npmjs.com/package/graphql-yoga/v/5.18.1) (from `^5.18.0`,
    in `dependencies`)

- [#9286](https://github.com/ardatan/graphql-mesh/pull/9286)
  [`2c11723`](https://github.com/ardatan/graphql-mesh/commit/2c1172385f90b1b2783663870eccb7b4fff7ef71)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@^8.1.12` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/8.1.12)
    (from `^8.1.11`, in `dependencies`)

## 0.108.30

### Patch Changes

- [#9283](https://github.com/ardatan/graphql-mesh/pull/9283)
  [`4f81520`](https://github.com/ardatan/graphql-mesh/commit/4f815200bde9abc509e6ce94a755b4eda333a112)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@^8.1.11` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/8.1.11)
    (from `^8.1.9`, in `dependencies`)
- Updated dependencies
  [[`4f81520`](https://github.com/ardatan/graphql-mesh/commit/4f815200bde9abc509e6ce94a755b4eda333a112)]:
  - @graphql-mesh/types@0.104.23
  - @graphql-mesh/cache-localforage@0.105.26
  - @graphql-mesh/merger-bare@0.105.27
  - @graphql-mesh/merger-stitching@0.105.27
  - @graphql-mesh/runtime@0.106.27
  - @graphql-mesh/store@0.104.27
  - @graphql-mesh/utils@0.104.25

## 0.108.29

### Patch Changes

- Updated dependencies
  [[`a442cbe`](https://github.com/ardatan/graphql-mesh/commit/a442cbe66898dcc5ddb2451e268176fa4cd97633),
  [`a442cbe`](https://github.com/ardatan/graphql-mesh/commit/a442cbe66898dcc5ddb2451e268176fa4cd97633),
  [`a442cbe`](https://github.com/ardatan/graphql-mesh/commit/a442cbe66898dcc5ddb2451e268176fa4cd97633),
  [`a442cbe`](https://github.com/ardatan/graphql-mesh/commit/a442cbe66898dcc5ddb2451e268176fa4cd97633),
  [`080aca9`](https://github.com/ardatan/graphql-mesh/commit/080aca90b3d102791d01ee4d3a9405dacadb06da)]:
  - @graphql-mesh/merger-stitching@0.105.26
  - @graphql-mesh/runtime@0.106.26
  - @graphql-mesh/types@0.104.22
  - @graphql-mesh/utils@0.104.24
  - @graphql-mesh/merger-bare@0.105.26
  - @graphql-mesh/cache-localforage@0.105.25
  - @graphql-mesh/store@0.104.26

## 0.108.28

### Patch Changes

- [#9224](https://github.com/ardatan/graphql-mesh/pull/9224)
  [`bf58d6d`](https://github.com/ardatan/graphql-mesh/commit/bf58d6d710f653baf621680e7e86b463a658fd28)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@envelop/core@^5.5.1` ↗︎](https://www.npmjs.com/package/@envelop/core/v/5.5.1) (from `^5.3.2`,
    in `dependencies`)
- Updated dependencies
  [[`d213cd9`](https://github.com/ardatan/graphql-mesh/commit/d213cd912412c65602120243094795c9a1b5a28e),
  [`bf58d6d`](https://github.com/ardatan/graphql-mesh/commit/bf58d6d710f653baf621680e7e86b463a658fd28),
  [`d213cd9`](https://github.com/ardatan/graphql-mesh/commit/d213cd912412c65602120243094795c9a1b5a28e),
  [`d213cd9`](https://github.com/ardatan/graphql-mesh/commit/d213cd912412c65602120243094795c9a1b5a28e),
  [`d213cd9`](https://github.com/ardatan/graphql-mesh/commit/d213cd912412c65602120243094795c9a1b5a28e)]:
  - @graphql-mesh/merger-stitching@0.105.25
  - @graphql-mesh/runtime@0.106.25
  - @graphql-mesh/types@0.104.21
  - @graphql-mesh/utils@0.104.23
  - @graphql-mesh/merger-bare@0.105.25
  - @graphql-mesh/cache-localforage@0.105.24
  - @graphql-mesh/store@0.104.25

## 0.108.27

### Patch Changes

- Updated dependencies
  [[`6c65df7`](https://github.com/ardatan/graphql-mesh/commit/6c65df7a99baf36f6c5d07d2bcd14fa2166b4909),
  [`6c65df7`](https://github.com/ardatan/graphql-mesh/commit/6c65df7a99baf36f6c5d07d2bcd14fa2166b4909),
  [`c632d70`](https://github.com/ardatan/graphql-mesh/commit/c632d70d15061cbd906257aba80298665685e361),
  [`a14d9c4`](https://github.com/ardatan/graphql-mesh/commit/a14d9c4186be0f14b01c03f3ff91f5823347f228),
  [`6c65df7`](https://github.com/ardatan/graphql-mesh/commit/6c65df7a99baf36f6c5d07d2bcd14fa2166b4909),
  [`6c65df7`](https://github.com/ardatan/graphql-mesh/commit/6c65df7a99baf36f6c5d07d2bcd14fa2166b4909),
  [`6e3779c`](https://github.com/ardatan/graphql-mesh/commit/6e3779c7672c582e7a53779669300d0f3c8c5d95)]:
  - @graphql-mesh/merger-stitching@0.105.24
  - @graphql-mesh/runtime@0.106.24
  - @graphql-mesh/store@0.104.24
  - @graphql-mesh/types@0.104.20
  - @graphql-mesh/utils@0.104.22
  - @graphql-mesh/merger-bare@0.105.24
  - @graphql-mesh/cache-localforage@0.105.23

## 0.108.26

### Patch Changes

- Updated dependencies
  [[`03c4735`](https://github.com/ardatan/graphql-mesh/commit/03c4735aad653ebd43d67b592d335bcb4666fbb9)]:
  - @graphql-mesh/runtime@0.106.23

## 0.108.25

### Patch Changes

- Updated dependencies
  [[`d61bc96`](https://github.com/ardatan/graphql-mesh/commit/d61bc96b1c0143105251d7b6a6eed60551936274)]:
  - @graphql-mesh/runtime@0.106.22
  - @graphql-mesh/utils@0.104.21
  - @graphql-mesh/cache-localforage@0.105.22
  - @graphql-mesh/merger-bare@0.105.23
  - @graphql-mesh/merger-stitching@0.105.23
  - @graphql-mesh/store@0.104.23

## 0.108.24

### Patch Changes

- [#9120](https://github.com/ardatan/graphql-mesh/pull/9120)
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/code-file-loader@^8.1.28` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/8.1.28)
    (from `^8.1.27`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@^8.1.9` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/8.1.9)
    (from `^8.1.8`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@^8.1.8` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/8.1.8)
    (from `^8.1.7`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@^11.0.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.0.0)
    (from `^10.11.0`, in `dependencies`)
- Updated dependencies
  [[`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`3f91b5a`](https://github.com/ardatan/graphql-mesh/commit/3f91b5a5ca6dcb470e0e3897dd96c607f6e358c8),
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`3f91b5a`](https://github.com/ardatan/graphql-mesh/commit/3f91b5a5ca6dcb470e0e3897dd96c607f6e358c8),
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`3f91b5a`](https://github.com/ardatan/graphql-mesh/commit/3f91b5a5ca6dcb470e0e3897dd96c607f6e358c8),
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`3f91b5a`](https://github.com/ardatan/graphql-mesh/commit/3f91b5a5ca6dcb470e0e3897dd96c607f6e358c8)]:
  - @graphql-mesh/cross-helpers@0.4.12
  - @graphql-mesh/merger-bare@0.105.22
  - @graphql-mesh/merger-stitching@0.105.22
  - @graphql-mesh/runtime@0.106.21
  - @graphql-mesh/store@0.104.22
  - @graphql-mesh/types@0.104.19
  - @graphql-mesh/utils@0.104.20
  - @graphql-mesh/cache-localforage@0.105.21

## 0.108.23

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.20
  - @graphql-mesh/utils@0.104.19
  - @graphql-mesh/cache-localforage@0.105.20
  - @graphql-mesh/merger-bare@0.105.21
  - @graphql-mesh/merger-stitching@0.105.21
  - @graphql-mesh/store@0.104.21

## 0.108.22

### Patch Changes

- [#9094](https://github.com/ardatan/graphql-mesh/pull/9094)
  [`3d12bc1`](https://github.com/ardatan/graphql-mesh/commit/3d12bc1ebb223d3d00c76add906c4c28bd2601fc)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-yoga/plugin-persisted-operations@^3.18.0` ↗︎](https://www.npmjs.com/package/@graphql-yoga/plugin-persisted-operations/v/3.18.0)
    (from `^3.17.1`, in `dependencies`)
  - Updated dependency
    [`graphql-yoga@^5.18.0` ↗︎](https://www.npmjs.com/package/graphql-yoga/v/5.18.0) (from `^5.17.1`,
    in `dependencies`)
- Updated dependencies
  [[`6f8bba6`](https://github.com/ardatan/graphql-mesh/commit/6f8bba61d7a9ffdb2c97a18707a68efa56d9fea8)]:
  - @graphql-mesh/store@0.104.20
  - @graphql-mesh/merger-stitching@0.105.20
  - @graphql-mesh/merger-bare@0.105.20

## 0.108.21

### Patch Changes

- [#9027](https://github.com/ardatan/graphql-mesh/pull/9027)
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/code-file-loader@^8.1.27` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/8.1.27)
    (from `^8.0.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@^8.1.8` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/8.1.8)
    (from `^8.0.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@^8.1.7` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/8.1.7)
    (from `^8.0.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@^10.11.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.11.0)
    (from `^10.8.0`, in `dependencies`)

- [#9037](https://github.com/ardatan/graphql-mesh/pull/9037)
  [`7c0b01e`](https://github.com/ardatan/graphql-mesh/commit/7c0b01e01b61853feb95ae5b5c4045507c5def1c)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-yoga/plugin-persisted-operations@^3.17.1` ↗︎](https://www.npmjs.com/package/@graphql-yoga/plugin-persisted-operations/v/3.17.1)
    (from `^3.0.0`, in `dependencies`)
  - Updated dependency
    [`graphql-yoga@^5.17.1` ↗︎](https://www.npmjs.com/package/graphql-yoga/v/5.17.1) (from `^5.13.4`,
    in `dependencies`)
- Updated dependencies
  [[`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2),
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2),
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2),
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2),
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2),
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2),
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2)]:
  - @graphql-mesh/cross-helpers@0.4.11
  - @graphql-mesh/merger-bare@0.105.19
  - @graphql-mesh/merger-stitching@0.105.19
  - @graphql-mesh/runtime@0.106.19
  - @graphql-mesh/store@0.104.19
  - @graphql-mesh/types@0.104.18
  - @graphql-mesh/utils@0.104.18
  - @graphql-mesh/cache-localforage@0.105.19

## 0.108.20

### Patch Changes

- Updated dependencies
  [[`3987b80`](https://github.com/ardatan/graphql-mesh/commit/3987b80a7e8bbeb3fc65360ac6d4a96587cdb4e6),
  [`3987b80`](https://github.com/ardatan/graphql-mesh/commit/3987b80a7e8bbeb3fc65360ac6d4a96587cdb4e6),
  [`3987b80`](https://github.com/ardatan/graphql-mesh/commit/3987b80a7e8bbeb3fc65360ac6d4a96587cdb4e6),
  [`3987b80`](https://github.com/ardatan/graphql-mesh/commit/3987b80a7e8bbeb3fc65360ac6d4a96587cdb4e6)]:
  - @graphql-mesh/merger-stitching@0.105.18
  - @graphql-mesh/runtime@0.106.18
  - @graphql-mesh/types@0.104.17
  - @graphql-mesh/utils@0.104.17
  - @graphql-mesh/merger-bare@0.105.18
  - @graphql-mesh/cache-localforage@0.105.18
  - @graphql-mesh/store@0.104.18

## 0.108.19

### Patch Changes

- Updated dependencies
  [[`da07ed0`](https://github.com/ardatan/graphql-mesh/commit/da07ed0ffd6d1637d86229f389a394ca3f7270f2),
  [`c9af42d`](https://github.com/ardatan/graphql-mesh/commit/c9af42d8be4a9009d2bd7fdbb7608d9904afb6f9)]:
  - @graphql-mesh/store@0.104.17
  - @graphql-mesh/merger-stitching@0.105.17
  - @graphql-mesh/merger-bare@0.105.17

## 0.108.18

### Patch Changes

- Updated dependencies
  [[`e920bb2`](https://github.com/ardatan/graphql-mesh/commit/e920bb238e7a793cdf6228ffc9089ec2f407cdb6),
  [`bb42d37`](https://github.com/ardatan/graphql-mesh/commit/bb42d37196e37c18289699db1a57aa3efd9a8a88),
  [`bb42d37`](https://github.com/ardatan/graphql-mesh/commit/bb42d37196e37c18289699db1a57aa3efd9a8a88)]:
  - @graphql-mesh/store@0.104.16
  - @graphql-mesh/types@0.104.16
  - @graphql-mesh/merger-stitching@0.105.16
  - @graphql-mesh/cache-localforage@0.105.17
  - @graphql-mesh/merger-bare@0.105.16
  - @graphql-mesh/runtime@0.106.17
  - @graphql-mesh/utils@0.104.16

## 0.108.17

### Patch Changes

- Updated dependencies
  [[`322cebf`](https://github.com/ardatan/graphql-mesh/commit/322cebfb87f7cd8b8d0cd2e92fcf87f80d5ddd84)]:
  - @graphql-mesh/runtime@0.106.16

## 0.108.16

### Patch Changes

- Updated dependencies
  [[`b077f20`](https://github.com/ardatan/graphql-mesh/commit/b077f2014379934deee9803adbed754926550098)]:
  - @graphql-mesh/types@0.104.15
  - @graphql-mesh/cache-localforage@0.105.16
  - @graphql-mesh/merger-bare@0.105.15
  - @graphql-mesh/merger-stitching@0.105.15
  - @graphql-mesh/runtime@0.106.15
  - @graphql-mesh/store@0.104.15
  - @graphql-mesh/utils@0.104.15

## 0.108.15

### Patch Changes

- Updated dependencies
  [[`1db3c6b`](https://github.com/ardatan/graphql-mesh/commit/1db3c6bc7e1b88e246b4e27562072312ea2bd266)]:
  - @graphql-mesh/types@0.104.14
  - @graphql-mesh/cache-localforage@0.105.15
  - @graphql-mesh/merger-bare@0.105.14
  - @graphql-mesh/merger-stitching@0.105.14
  - @graphql-mesh/runtime@0.106.14
  - @graphql-mesh/store@0.104.14
  - @graphql-mesh/utils@0.104.14

## 0.108.14

### Patch Changes

- [#8776](https://github.com/ardatan/graphql-mesh/pull/8776)
  [`e4204ad`](https://github.com/ardatan/graphql-mesh/commit/e4204ad7ac39a247ee5ae0da18f2051e543ba1fb)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - dependencies updates:
  - Updated dependency
    [`@envelop/core@^5.3.2` ↗︎](https://www.npmjs.com/package/@envelop/core/v/5.3.2) (from `^5.1.0`,
    in `dependencies`)
- Updated dependencies
  [[`dfc6bc1`](https://github.com/ardatan/graphql-mesh/commit/dfc6bc10769092e6e44bf93a516f8d4e3dd1c681),
  [`dfc6bc1`](https://github.com/ardatan/graphql-mesh/commit/dfc6bc10769092e6e44bf93a516f8d4e3dd1c681),
  [`e4204ad`](https://github.com/ardatan/graphql-mesh/commit/e4204ad7ac39a247ee5ae0da18f2051e543ba1fb),
  [`dfc6bc1`](https://github.com/ardatan/graphql-mesh/commit/dfc6bc10769092e6e44bf93a516f8d4e3dd1c681),
  [`dfc6bc1`](https://github.com/ardatan/graphql-mesh/commit/dfc6bc10769092e6e44bf93a516f8d4e3dd1c681),
  [`865b000`](https://github.com/ardatan/graphql-mesh/commit/865b000024850b1d98fe39244e8eb432e4c04d38)]:
  - @graphql-mesh/merger-stitching@0.105.13
  - @graphql-mesh/runtime@0.106.13
  - @graphql-mesh/types@0.104.13
  - @graphql-mesh/utils@0.104.13
  - @graphql-mesh/merger-bare@0.105.13
  - @graphql-mesh/cache-localforage@0.105.14
  - @graphql-mesh/store@0.104.13

## 0.108.13

### Patch Changes

- Updated dependencies
  [[`ffec6e7`](https://github.com/ardatan/graphql-mesh/commit/ffec6e7ae007b7019a895d4dbee79177a4a0a13e)]:
  - @graphql-mesh/utils@0.104.12
  - @graphql-mesh/cache-localforage@0.105.13
  - @graphql-mesh/merger-bare@0.105.12
  - @graphql-mesh/merger-stitching@0.105.12
  - @graphql-mesh/runtime@0.106.12
  - @graphql-mesh/store@0.104.12
  - @graphql-mesh/types@0.104.12

## 0.108.12

### Patch Changes

- Updated dependencies
  [[`d61faf0`](https://github.com/ardatan/graphql-mesh/commit/d61faf0370969cbd83acf04f4ca2f1c9253cc0e7)]:
  - @graphql-mesh/utils@0.104.11
  - @graphql-mesh/cache-localforage@0.105.12
  - @graphql-mesh/merger-bare@0.105.11
  - @graphql-mesh/merger-stitching@0.105.11
  - @graphql-mesh/runtime@0.106.11
  - @graphql-mesh/store@0.104.11
  - @graphql-mesh/types@0.104.11

## 0.108.11

### Patch Changes

- Updated dependencies
  [[`7852ccd`](https://github.com/ardatan/graphql-mesh/commit/7852ccde178e590740d533fcfc29dd1f74a91859),
  [`7852ccd`](https://github.com/ardatan/graphql-mesh/commit/7852ccde178e590740d533fcfc29dd1f74a91859)]:
  - @graphql-mesh/utils@0.104.10
  - @graphql-mesh/cache-localforage@0.105.11
  - @graphql-mesh/merger-bare@0.105.10
  - @graphql-mesh/merger-stitching@0.105.10
  - @graphql-mesh/runtime@0.106.10
  - @graphql-mesh/store@0.104.10
  - @graphql-mesh/types@0.104.10

## 0.108.10

### Patch Changes

- [#8733](https://github.com/ardatan/graphql-mesh/pull/8733)
  [`0c18fe1`](https://github.com/ardatan/graphql-mesh/commit/0c18fe12b1d92af006e945b19e9207cb16a1ee7e)
  Thanks [@ardatan](https://github.com/ardatan)! - Support Type Merging within additional type defs
  for subscriptions

  This allows subscription events to resolve fields from other subgraphs.

  For example, if you have a `products` subgraph like this:

  ```gql filename="products.graphql"
  type Query {
    hello: String!
  }
  type Product @key(fields: "id") {
    id: ID!
    name: String!
    price: Float!
  }
  ```

  we need add the subscription fields like this:

  ```ts filename="mesh.config.ts"
  import { defineConfig, loadGraphQLHTTPSubgraph } from '@graphql-mesh/compose-cli'

  export const composeConfig = defineConfig({
    subgraphs: [
      {
        sourceHandler: loadGraphQLHTTPSubgraph('products', {
          endpoint: `http://localhost:3000/graphql`
        })
      }
    ],
    additionalTypeDefs: /* GraphQL */ `
      extend schema {
        subscription: Subscription
      }
      type Subscription {
        newProduct: Product! @resolveTo(pubsubTopic: "new_product", sourceName: "products")
      }
    `
  })
  ```

  you can subscribe to Hive Gateway like this:

  ```graphql
  subscription {
    newProduct {
      name
      price
    }
  }
  ```

  emit an event to the Redis instance on the `new_product` topic this:

  ```redis
  PUBLISH new_product '{"id":"roomba70x"}'
  ```

  The subscriber will then receive the following event:

  ```json
  {
    "data": {
      "newProduct": {
        "name": "Roomba 70x",
        "price": 279.99
      }
    }
  }
  ```

  Because Hive Gateway merged the `Product` type from the `products` subgraph into the root schema,
  it can resolve the `name` and `price` fields even though they are not defined in the
  `additionalTypeDefs`.

- Updated dependencies
  [[`0c18fe1`](https://github.com/ardatan/graphql-mesh/commit/0c18fe12b1d92af006e945b19e9207cb16a1ee7e)]:
  - @graphql-mesh/types@0.104.9
  - @graphql-mesh/utils@0.104.9
  - @graphql-mesh/cache-localforage@0.105.10
  - @graphql-mesh/merger-bare@0.105.9
  - @graphql-mesh/merger-stitching@0.105.9
  - @graphql-mesh/runtime@0.106.9
  - @graphql-mesh/store@0.104.9

## 0.108.9

### Patch Changes

- Updated dependencies
  [[`fb6e935`](https://github.com/ardatan/graphql-mesh/commit/fb6e935c059d1508f60c7e1105df865a76aeec07),
  [`fb6e935`](https://github.com/ardatan/graphql-mesh/commit/fb6e935c059d1508f60c7e1105df865a76aeec07),
  [`fb6e935`](https://github.com/ardatan/graphql-mesh/commit/fb6e935c059d1508f60c7e1105df865a76aeec07)]:
  - @graphql-mesh/types@0.104.8
  - @graphql-mesh/cache-localforage@0.105.9
  - @graphql-mesh/utils@0.104.8
  - @graphql-mesh/merger-bare@0.105.8
  - @graphql-mesh/merger-stitching@0.105.8
  - @graphql-mesh/runtime@0.106.8
  - @graphql-mesh/store@0.104.8

## 0.108.8

### Patch Changes

- Updated dependencies
  [[`f76c07f`](https://github.com/ardatan/graphql-mesh/commit/f76c07f2bdd47f8a2593eb74b77a9e1a518afeb0),
  [`c37c23b`](https://github.com/ardatan/graphql-mesh/commit/c37c23bae7f95ea4580b66c57c7e160a485614cf)]:
  - @graphql-mesh/runtime@0.106.7
  - @graphql-mesh/types@0.104.7
  - @graphql-mesh/utils@0.104.7
  - @graphql-mesh/cache-localforage@0.105.8
  - @graphql-mesh/merger-bare@0.105.7
  - @graphql-mesh/merger-stitching@0.105.7
  - @graphql-mesh/store@0.104.7

## 0.108.7

### Patch Changes

- Updated dependencies
  [[`e2666bc`](https://github.com/ardatan/graphql-mesh/commit/e2666bc151e63f319fe65d2f3e18bdfe1e305b2a)]:
  - @graphql-mesh/utils@0.104.6
  - @graphql-mesh/cache-localforage@0.105.7
  - @graphql-mesh/merger-bare@0.105.6
  - @graphql-mesh/merger-stitching@0.105.6
  - @graphql-mesh/runtime@0.106.6
  - @graphql-mesh/store@0.104.6
  - @graphql-mesh/types@0.104.6

## 0.108.6

### Patch Changes

- Updated dependencies
  [[`9d61d75`](https://github.com/ardatan/graphql-mesh/commit/9d61d75c462a577b5fa4fe3285370abb6ea064c8)]:
  - @graphql-mesh/utils@0.104.5
  - @graphql-mesh/cache-localforage@0.105.6
  - @graphql-mesh/merger-bare@0.105.5
  - @graphql-mesh/merger-stitching@0.105.5
  - @graphql-mesh/runtime@0.106.5
  - @graphql-mesh/store@0.104.5
  - @graphql-mesh/types@0.104.5

## 0.108.5

### Patch Changes

- Updated dependencies
  [[`6b4c546`](https://github.com/ardatan/graphql-mesh/commit/6b4c5467285d502940316eb430c292e52fb928f2)]:
  - @graphql-mesh/types@0.104.4
  - @graphql-mesh/cache-localforage@0.105.5
  - @graphql-mesh/merger-bare@0.105.4
  - @graphql-mesh/merger-stitching@0.105.4
  - @graphql-mesh/runtime@0.106.4
  - @graphql-mesh/store@0.104.4
  - @graphql-mesh/utils@0.104.4

## 0.108.4

### Patch Changes

- [#8615](https://github.com/ardatan/graphql-mesh/pull/8615)
  [`0af3d0c`](https://github.com/ardatan/graphql-mesh/commit/0af3d0c77a0226b4f2339ba46012b3e00c13e65c)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - dependencies updates:
  - Updated dependency
    [`@whatwg-node/fetch@^0.10.6` ↗︎](https://www.npmjs.com/package/@whatwg-node/fetch/v/0.10.6)
    (from `^0.10.4`, in `dependencies`)
  - Updated dependency
    [`graphql-yoga@^5.13.4` ↗︎](https://www.npmjs.com/package/graphql-yoga/v/5.13.4) (from `^5.12.0`,
    in `dependencies`)

- [#8615](https://github.com/ardatan/graphql-mesh/pull/8615)
  [`0af3d0c`](https://github.com/ardatan/graphql-mesh/commit/0af3d0c77a0226b4f2339ba46012b3e00c13e65c)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - Update graphql-yoga and whatwg-node packages

  In light of https://github.com/ardatan/whatwg-node/pull/2305. Please upgrade as soon as possible!

- Updated dependencies
  [[`0af3d0c`](https://github.com/ardatan/graphql-mesh/commit/0af3d0c77a0226b4f2339ba46012b3e00c13e65c),
  [`0af3d0c`](https://github.com/ardatan/graphql-mesh/commit/0af3d0c77a0226b4f2339ba46012b3e00c13e65c),
  [`0af3d0c`](https://github.com/ardatan/graphql-mesh/commit/0af3d0c77a0226b4f2339ba46012b3e00c13e65c)]:
  - @graphql-mesh/runtime@0.106.3
  - @graphql-mesh/utils@0.104.3
  - @graphql-mesh/cache-localforage@0.105.4
  - @graphql-mesh/merger-bare@0.105.3
  - @graphql-mesh/merger-stitching@0.105.3
  - @graphql-mesh/store@0.104.3
  - @graphql-mesh/types@0.104.3

## 0.108.3

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/cache-localforage@0.105.3

## 0.108.2

### Patch Changes

- Updated dependencies
  [[`1b5d072`](https://github.com/ardatan/graphql-mesh/commit/1b5d07211e2e67bc939f1def3d19c45a7a4eb28b)]:
  - @graphql-mesh/utils@0.104.2
  - @graphql-mesh/cache-localforage@0.105.2
  - @graphql-mesh/merger-bare@0.105.2
  - @graphql-mesh/merger-stitching@0.105.2
  - @graphql-mesh/runtime@0.106.2
  - @graphql-mesh/store@0.104.2
  - @graphql-mesh/types@0.104.2

## 0.108.1

### Patch Changes

- Updated dependencies
  [[`b6c083c`](https://github.com/ardatan/graphql-mesh/commit/b6c083ce9e9305874cf847246fefda3fe068e8b4),
  [`f416982`](https://github.com/ardatan/graphql-mesh/commit/f4169823bce2abf093bd53249d1d1208ea459a5d)]:
  - @graphql-mesh/utils@0.104.1
  - @graphql-mesh/cache-localforage@0.105.1
  - @graphql-mesh/merger-bare@0.105.1
  - @graphql-mesh/merger-stitching@0.105.1
  - @graphql-mesh/runtime@0.106.1
  - @graphql-mesh/store@0.104.1
  - @graphql-mesh/types@0.104.1

## 0.108.0

### Patch Changes

- Updated dependencies
  [[`4528794`](https://github.com/ardatan/graphql-mesh/commit/45287948dbfbe07c3f60f9c36253099c549207d9),
  [`4528794`](https://github.com/ardatan/graphql-mesh/commit/45287948dbfbe07c3f60f9c36253099c549207d9)]:
  - @graphql-mesh/utils@0.104.0
  - @graphql-mesh/cache-localforage@0.105.0
  - @graphql-mesh/merger-bare@0.105.0
  - @graphql-mesh/merger-stitching@0.105.0
  - @graphql-mesh/runtime@0.106.0
  - @graphql-mesh/store@0.104.0
  - @graphql-mesh/types@0.104.0

## 0.107.2

### Patch Changes

- Updated dependencies
  [[`903124f`](https://github.com/ardatan/graphql-mesh/commit/903124f8245a518aac50ef8d0eff2fef01a206f2)]:
  - @graphql-mesh/utils@0.103.21
  - @graphql-mesh/cache-localforage@0.104.2
  - @graphql-mesh/merger-bare@0.104.24
  - @graphql-mesh/merger-stitching@0.104.21
  - @graphql-mesh/runtime@0.105.23
  - @graphql-mesh/store@0.103.21
  - @graphql-mesh/types@0.103.21

## 0.107.1

### Patch Changes

- Updated dependencies
  [[`3f5e0a1`](https://github.com/ardatan/graphql-mesh/commit/3f5e0a13c8a07bd68ec19e4da94f34030cc7d3dc),
  [`3f5e0a1`](https://github.com/ardatan/graphql-mesh/commit/3f5e0a13c8a07bd68ec19e4da94f34030cc7d3dc)]:
  - @graphql-mesh/runtime@0.105.22
  - @graphql-mesh/utils@0.103.20
  - @graphql-mesh/cache-localforage@0.104.1
  - @graphql-mesh/merger-bare@0.104.23
  - @graphql-mesh/merger-stitching@0.104.20
  - @graphql-mesh/store@0.103.20
  - @graphql-mesh/types@0.103.20

## 0.107.0

### Patch Changes

- Updated dependencies
  [[`e89e3f1`](https://github.com/ardatan/graphql-mesh/commit/e89e3f1706f15fe04831e8731ee4812ceb785fd2)]:
  - @graphql-mesh/cache-localforage@0.104.0

## 0.106.27

### Patch Changes

- Updated dependencies
  [[`7261e48`](https://github.com/ardatan/graphql-mesh/commit/7261e4811897eba87c9d599e6e51e00b3b7fdf21)]:
  - @graphql-mesh/cache-localforage@0.103.21

## 0.106.26

### Patch Changes

- Updated dependencies
  [[`d9cf1d3`](https://github.com/ardatan/graphql-mesh/commit/d9cf1d389c6d685a9d6cc50ff4be03380fd085f1)]:
  - @graphql-mesh/types@0.103.19
  - @graphql-mesh/cache-localforage@0.103.20
  - @graphql-mesh/merger-bare@0.104.22
  - @graphql-mesh/merger-stitching@0.104.19
  - @graphql-mesh/runtime@0.105.21
  - @graphql-mesh/store@0.103.19
  - @graphql-mesh/utils@0.103.19

## 0.106.25

### Patch Changes

- [#8409](https://github.com/ardatan/graphql-mesh/pull/8409)
  [`ab0863b`](https://github.com/ardatan/graphql-mesh/commit/ab0863ba367552e4b1ced1063ae7cb3a5f81b3b2)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@envelop/core@^5.1.0` ↗︎](https://www.npmjs.com/package/@envelop/core/v/5.1.0) (from `^5.0.0`,
    in `dependencies`)
  - Updated dependency
    [`@whatwg-node/fetch@^0.10.4` ↗︎](https://www.npmjs.com/package/@whatwg-node/fetch/v/0.10.4)
    (from `^0.10.0`, in `dependencies`)
  - Added dependency [`graphql-yoga@^5.12.0` ↗︎](https://www.npmjs.com/package/graphql-yoga/v/5.12.0)
    (to `dependencies`)
- Updated dependencies
  [[`ab0863b`](https://github.com/ardatan/graphql-mesh/commit/ab0863ba367552e4b1ced1063ae7cb3a5f81b3b2),
  [`ab0863b`](https://github.com/ardatan/graphql-mesh/commit/ab0863ba367552e4b1ced1063ae7cb3a5f81b3b2)]:
  - @graphql-mesh/runtime@0.105.20
  - @graphql-mesh/utils@0.103.18
  - @graphql-mesh/cache-localforage@0.103.19
  - @graphql-mesh/merger-bare@0.104.21
  - @graphql-mesh/merger-stitching@0.104.18
  - @graphql-mesh/store@0.103.18
  - @graphql-mesh/types@0.103.18

## 0.106.24

### Patch Changes

- Updated dependencies
  [[`acde564`](https://github.com/ardatan/graphql-mesh/commit/acde564bdc697115a3f5fe672eabeb38701af79d)]:
  - @graphql-mesh/runtime@0.105.19

## 0.106.23

### Patch Changes

- Updated dependencies
  [[`eee582a`](https://github.com/ardatan/graphql-mesh/commit/eee582a4cf78d8f7b0e303b522e6a97bd0ad4f2a)]:
  - @graphql-mesh/utils@0.103.17
  - @graphql-mesh/cache-localforage@0.103.18
  - @graphql-mesh/merger-bare@0.104.20
  - @graphql-mesh/merger-stitching@0.104.17
  - @graphql-mesh/runtime@0.105.18
  - @graphql-mesh/store@0.103.17
  - @graphql-mesh/types@0.103.17

## 0.106.22

### Patch Changes

- [#8375](https://github.com/ardatan/graphql-mesh/pull/8375)
  [`b44f8b7`](https://github.com/ardatan/graphql-mesh/commit/b44f8b7a413c8adb213b22fb8a243ca6aa06d2bd)
  Thanks [@ardatan](https://github.com/ardatan)! - More clear key-value pairs in the logs

- Updated dependencies
  [[`b44f8b7`](https://github.com/ardatan/graphql-mesh/commit/b44f8b7a413c8adb213b22fb8a243ca6aa06d2bd)]:
  - @graphql-mesh/merger-bare@0.104.19
  - @graphql-mesh/runtime@0.105.17
  - @graphql-mesh/types@0.103.16
  - @graphql-mesh/utils@0.103.16
  - @graphql-mesh/cache-localforage@0.103.17
  - @graphql-mesh/merger-stitching@0.104.16
  - @graphql-mesh/store@0.103.16

## 0.106.21

### Patch Changes

- Updated dependencies
  [[`b5c05c4`](https://github.com/ardatan/graphql-mesh/commit/b5c05c4c5862525c76d69e8c166e71378f69bda0)]:
  - @graphql-mesh/types@0.103.15
  - @graphql-mesh/cache-localforage@0.103.16
  - @graphql-mesh/merger-bare@0.104.18
  - @graphql-mesh/merger-stitching@0.104.15
  - @graphql-mesh/runtime@0.105.16
  - @graphql-mesh/store@0.103.15
  - @graphql-mesh/utils@0.103.15

## 0.106.20

### Patch Changes

- Updated dependencies
  [[`fc44a1e`](https://github.com/ardatan/graphql-mesh/commit/fc44a1e66c8bc8f27dc7e5e642031d17d75c0db8)]:
  - @graphql-mesh/types@0.103.14
  - @graphql-mesh/cache-localforage@0.103.15
  - @graphql-mesh/merger-bare@0.104.17
  - @graphql-mesh/merger-stitching@0.104.14
  - @graphql-mesh/runtime@0.105.15
  - @graphql-mesh/store@0.103.14
  - @graphql-mesh/utils@0.103.14

## 0.106.19

### Patch Changes

- [#8362](https://github.com/ardatan/graphql-mesh/pull/8362)
  [`ce5e094`](https://github.com/ardatan/graphql-mesh/commit/ce5e0941e5a9445a0844d7225cf950a813011e9a)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.8.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.8.0)
    (from `^10.6.0`, in `dependencies`)
- Updated dependencies
  [[`ce5e094`](https://github.com/ardatan/graphql-mesh/commit/ce5e0941e5a9445a0844d7225cf950a813011e9a),
  [`ce5e094`](https://github.com/ardatan/graphql-mesh/commit/ce5e0941e5a9445a0844d7225cf950a813011e9a),
  [`ce5e094`](https://github.com/ardatan/graphql-mesh/commit/ce5e0941e5a9445a0844d7225cf950a813011e9a),
  [`ce5e094`](https://github.com/ardatan/graphql-mesh/commit/ce5e0941e5a9445a0844d7225cf950a813011e9a),
  [`ce5e094`](https://github.com/ardatan/graphql-mesh/commit/ce5e0941e5a9445a0844d7225cf950a813011e9a),
  [`ce5e094`](https://github.com/ardatan/graphql-mesh/commit/ce5e0941e5a9445a0844d7225cf950a813011e9a),
  [`ce5e094`](https://github.com/ardatan/graphql-mesh/commit/ce5e0941e5a9445a0844d7225cf950a813011e9a)]:
  - @graphql-mesh/cross-helpers@0.4.10
  - @graphql-mesh/merger-bare@0.104.16
  - @graphql-mesh/merger-stitching@0.104.13
  - @graphql-mesh/runtime@0.105.14
  - @graphql-mesh/store@0.103.13
  - @graphql-mesh/types@0.103.13
  - @graphql-mesh/utils@0.103.13
  - @graphql-mesh/cache-localforage@0.103.14

## 0.106.18

### Patch Changes

- Updated dependencies
  [[`5180b06`](https://github.com/ardatan/graphql-mesh/commit/5180b068568042e764558a19194b8bae69354fe2),
  [`5180b06`](https://github.com/ardatan/graphql-mesh/commit/5180b068568042e764558a19194b8bae69354fe2),
  [`c54e361`](https://github.com/ardatan/graphql-mesh/commit/c54e36110256541e03380b0d537085848169116b)]:
  - @graphql-mesh/runtime@0.105.13
  - @graphql-mesh/utils@0.103.12
  - @graphql-mesh/types@0.103.12
  - @graphql-mesh/cache-localforage@0.103.13
  - @graphql-mesh/merger-bare@0.104.15
  - @graphql-mesh/merger-stitching@0.104.12
  - @graphql-mesh/store@0.103.12

## 0.106.17

### Patch Changes

- Updated dependencies
  [[`3fc1f3e`](https://github.com/ardatan/graphql-mesh/commit/3fc1f3e046c02107d7fecf367756c7196fbe6ce1),
  [`4011203`](https://github.com/ardatan/graphql-mesh/commit/40112034a2e248eda94883a39a3f8682189f4288)]:
  - @graphql-mesh/types@0.103.11
  - @graphql-mesh/utils@0.103.11
  - @graphql-mesh/cache-localforage@0.103.12
  - @graphql-mesh/merger-bare@0.104.14
  - @graphql-mesh/merger-stitching@0.104.11
  - @graphql-mesh/runtime@0.105.12
  - @graphql-mesh/store@0.103.11

## 0.106.16

### Patch Changes

- Updated dependencies
  [[`36dc08b`](https://github.com/ardatan/graphql-mesh/commit/36dc08b0fd06a65301d3b10b3403cd90e40f5ee1)]:
  - @graphql-mesh/runtime@0.105.11

## 0.106.15

### Patch Changes

- Updated dependencies
  [[`b750a41`](https://github.com/ardatan/graphql-mesh/commit/b750a410c082d64a04f21023790f2ff2c46f5eb9)]:
  - @graphql-mesh/utils@0.103.10
  - @graphql-mesh/cache-localforage@0.103.11
  - @graphql-mesh/merger-bare@0.104.13
  - @graphql-mesh/merger-stitching@0.104.10
  - @graphql-mesh/runtime@0.105.10
  - @graphql-mesh/store@0.103.10
  - @graphql-mesh/types@0.103.10

## 0.106.14

### Patch Changes

- [`6991fe3`](https://github.com/ardatan/graphql-mesh/commit/6991fe321181dba401e081d26d268e1d2d346ed6)
  Thanks [@ardatan](https://github.com/ardatan)! - Fix transform variable name

## 0.106.13

### Patch Changes

- [#8150](https://github.com/ardatan/graphql-mesh/pull/8150)
  [`10ba2c4`](https://github.com/ardatan/graphql-mesh/commit/10ba2c42549dacff9c4e6be87ee50b608be62ddc)
  Thanks [@ardatan](https://github.com/ardatan)! - Fix support for bundling environments like
  Next.js Regression introduced in [#8082](https://github.com/ardatan/graphql-mesh/pull/8082)
- Updated dependencies
  [[`10ba2c4`](https://github.com/ardatan/graphql-mesh/commit/10ba2c42549dacff9c4e6be87ee50b608be62ddc)]:
  - @graphql-mesh/utils@0.103.9
  - @graphql-mesh/cache-localforage@0.103.10
  - @graphql-mesh/merger-bare@0.104.12
  - @graphql-mesh/merger-stitching@0.104.9
  - @graphql-mesh/runtime@0.105.9
  - @graphql-mesh/store@0.103.9
  - @graphql-mesh/types@0.103.9

## 0.106.12

### Patch Changes

- Updated dependencies
  [[`38322fc`](https://github.com/ardatan/graphql-mesh/commit/38322fc6df77a6c1a47e7e4a28dc3f808b452c0d)]:
  - @graphql-mesh/merger-bare@0.104.11

## 0.106.11

### Patch Changes

- Updated dependencies
  [[`c6c11ff`](https://github.com/ardatan/graphql-mesh/commit/c6c11ff22ec213db1371e5300d22d4cf2529fc80)]:
  - @graphql-mesh/merger-bare@0.104.10

## 0.106.10

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/cache-localforage@0.103.9

## 0.106.9

### Patch Changes

- [#8082](https://github.com/ardatan/graphql-mesh/pull/8082)
  [`93fb364`](https://github.com/ardatan/graphql-mesh/commit/93fb3643d90c52084725d79b586ace8ecd570911)
  Thanks [@ardatan](https://github.com/ardatan)! - Import enhancements

- Updated dependencies
  [[`93fb364`](https://github.com/ardatan/graphql-mesh/commit/93fb3643d90c52084725d79b586ace8ecd570911)]:
  - @graphql-mesh/runtime@0.105.8
  - @graphql-mesh/utils@0.103.8
  - @graphql-mesh/cache-localforage@0.103.8
  - @graphql-mesh/merger-bare@0.104.9
  - @graphql-mesh/merger-stitching@0.104.8
  - @graphql-mesh/store@0.103.8
  - @graphql-mesh/types@0.103.8

## 0.106.8

### Patch Changes

- Updated dependencies
  [[`1a7adbf`](https://github.com/ardatan/graphql-mesh/commit/1a7adbf28f126c0fc8ba834f8a7db886f7fba876),
  [`c2349ef`](https://github.com/ardatan/graphql-mesh/commit/c2349ef8029b2e555e9dc8afc1b0ee436ba4d85e),
  [`e82d900`](https://github.com/ardatan/graphql-mesh/commit/e82d900361e539eb39afed2a328339df92551419)]:
  - @graphql-mesh/merger-stitching@0.104.7
  - @graphql-mesh/store@0.103.7
  - @graphql-mesh/merger-bare@0.104.8
  - @graphql-mesh/types@0.103.7
  - @graphql-mesh/cache-localforage@0.103.7
  - @graphql-mesh/runtime@0.105.7
  - @graphql-mesh/utils@0.103.7

## 0.106.7

### Patch Changes

- [#8092](https://github.com/ardatan/graphql-mesh/pull/8092)
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Added dependency
    [`@graphql-mesh/cross-helpers@^0.4.8` ↗︎](https://www.npmjs.com/package/@graphql-mesh/cross-helpers/v/0.4.8)
    (to `dependencies`)
  - Added dependency
    [`@graphql-mesh/runtime@^0.105.5` ↗︎](https://www.npmjs.com/package/@graphql-mesh/runtime/v/0.105.5)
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
  - Added dependency
    [`@graphql-tools/utils@^10.6.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.6.0)
    (to `dependencies`)
  - Added dependency [`tslib@^2.4.0` ↗︎](https://www.npmjs.com/package/tslib/v/2.4.0) (to
    `dependencies`)
  - Removed dependency
    [`@graphql-mesh/cross-helpers@^0.4.8` ↗︎](https://www.npmjs.com/package/@graphql-mesh/cross-helpers/v/0.4.8)
    (from `peerDependencies`)
  - Removed dependency
    [`@graphql-mesh/runtime@^0.105.5` ↗︎](https://www.npmjs.com/package/@graphql-mesh/runtime/v/0.105.5)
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
  - Removed dependency
    [`@graphql-tools/utils@^10.6.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.6.0)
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
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9),
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9)]:
  - @graphql-mesh/cache-localforage@0.103.6
  - @graphql-mesh/cross-helpers@0.4.9
  - @graphql-mesh/merger-bare@0.104.7
  - @graphql-mesh/merger-stitching@0.104.6
  - @graphql-mesh/runtime@0.105.6
  - @graphql-mesh/store@0.103.6
  - @graphql-mesh/types@0.103.6
  - @graphql-mesh/utils@0.103.6

## 0.106.6

### Patch Changes

- Updated dependencies
  [[`ace9bac`](https://github.com/ardatan/graphql-mesh/commit/ace9bacac93a940a96e013facc1c5e9ae1d26de8)]:
  - @graphql-mesh/merger-bare@0.104.6

## 0.106.5

### Patch Changes

- Updated dependencies
  [[`d41419b`](https://github.com/ardatan/graphql-mesh/commit/d41419b109b5752a2f22eb42aac1059ee1e63463),
  [`9f9f6fe`](https://github.com/ardatan/graphql-mesh/commit/9f9f6fe61c74eaa6572866eddd97c348307107a8)]:
  - @graphql-mesh/merger-bare@0.104.5
  - @graphql-mesh/utils@0.103.5
  - @graphql-mesh/cache-localforage@0.103.5
  - @graphql-mesh/merger-stitching@0.104.5
  - @graphql-mesh/runtime@0.105.5
  - @graphql-mesh/store@0.103.5
  - @graphql-mesh/types@0.103.5

## 0.106.4

### Patch Changes

- Updated dependencies
  [[`8fcfe3f`](https://github.com/ardatan/graphql-mesh/commit/8fcfe3f78a0be53e3b474231bfe7ee0594e54f91)]:
  - @graphql-mesh/types@0.103.4
  - @graphql-mesh/cache-localforage@0.103.4
  - @graphql-mesh/merger-bare@0.104.4
  - @graphql-mesh/merger-stitching@0.104.4
  - @graphql-mesh/runtime@0.105.4
  - @graphql-mesh/store@0.103.4
  - @graphql-mesh/utils@0.103.4

## 0.106.3

### Patch Changes

- Updated dependencies
  [[`6360755`](https://github.com/ardatan/graphql-mesh/commit/63607552017ed462c0555ad2e2ec6466c10d7ae4)]:
  - @graphql-mesh/runtime@0.105.3
  - @graphql-mesh/utils@0.103.3
  - @graphql-mesh/cache-localforage@0.103.3
  - @graphql-mesh/merger-bare@0.104.3
  - @graphql-mesh/merger-stitching@0.104.3
  - @graphql-mesh/store@0.103.3
  - @graphql-mesh/types@0.103.3

## 0.106.2

### Patch Changes

- Updated dependencies
  [[`bfd8929`](https://github.com/ardatan/graphql-mesh/commit/bfd89297b0fe4dbdd0fecff8c35c316e874b9a56)]:
  - @graphql-mesh/runtime@0.105.2
  - @graphql-mesh/utils@0.103.2
  - @graphql-mesh/cache-localforage@0.103.2
  - @graphql-mesh/merger-bare@0.104.2
  - @graphql-mesh/merger-stitching@0.104.2
  - @graphql-mesh/store@0.103.2
  - @graphql-mesh/types@0.103.2

## 0.106.1

### Patch Changes

- [#7978](https://github.com/ardatan/graphql-mesh/pull/7978)
  [`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.6.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.6.0)
    (from `^10.5.5`, in `peerDependencies`)
- Updated dependencies
  [[`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac),
  [`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac),
  [`ffe8656`](https://github.com/ardatan/graphql-mesh/commit/ffe8656c05dc68f60c5abbddfb850938eb5bdae6),
  [`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac),
  [`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac),
  [`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac),
  [`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac),
  [`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac)]:
  - @graphql-mesh/cross-helpers@0.4.8
  - @graphql-mesh/merger-bare@0.104.1
  - @graphql-mesh/merger-stitching@0.104.1
  - @graphql-mesh/runtime@0.105.1
  - @graphql-mesh/store@0.103.1
  - @graphql-mesh/types@0.103.1
  - @graphql-mesh/utils@0.103.1
  - @graphql-mesh/cache-localforage@0.103.1

## 0.106.0

### Patch Changes

- Updated dependencies
  [[`0e49907`](https://github.com/ardatan/graphql-mesh/commit/0e49907cf19d91fe40c28237aa79bd55742b371f),
  [`9873b33`](https://github.com/ardatan/graphql-mesh/commit/9873b33f0cc6c3b3a3c3dc1a0a1cb18c827b8722)]:
  - @graphql-mesh/utils@0.103.0
  - @graphql-mesh/cache-localforage@0.103.0
  - @graphql-mesh/merger-bare@0.104.0
  - @graphql-mesh/merger-stitching@0.104.0
  - @graphql-mesh/runtime@0.105.0
  - @graphql-mesh/store@0.103.0
  - @graphql-mesh/types@0.103.0

## 0.105.2

### Patch Changes

- Updated dependencies
  [[`53b6870`](https://github.com/ardatan/graphql-mesh/commit/53b687064a8decec5a7458d73f9852c0629ae79f),
  [`fcf18fb`](https://github.com/ardatan/graphql-mesh/commit/fcf18fb79cc5091c15d5d0fd37e7519dbd069c56)]:
  - @graphql-mesh/merger-bare@0.103.2
  - @graphql-mesh/store@0.102.13
  - @graphql-mesh/merger-stitching@0.103.2
  - @graphql-mesh/types@0.102.13
  - @graphql-mesh/cache-localforage@0.102.13
  - @graphql-mesh/runtime@0.104.2
  - @graphql-mesh/utils@0.102.13

## 0.105.1

### Patch Changes

- [#7914](https://github.com/ardatan/graphql-mesh/pull/7914)
  [`eee53b9`](https://github.com/ardatan/graphql-mesh/commit/eee53b9f455653166c39bca627b3261fbefe4eb7)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@whatwg-node/fetch@^0.10.0` ↗︎](https://www.npmjs.com/package/@whatwg-node/fetch/v/0.10.0)
    (from `^0.9.0`, in `dependencies`)
- Updated dependencies
  [[`eee53b9`](https://github.com/ardatan/graphql-mesh/commit/eee53b9f455653166c39bca627b3261fbefe4eb7),
  [`eee53b9`](https://github.com/ardatan/graphql-mesh/commit/eee53b9f455653166c39bca627b3261fbefe4eb7)]:
  - @graphql-mesh/runtime@0.104.1
  - @graphql-mesh/utils@0.102.12
  - @graphql-mesh/cache-localforage@0.102.12
  - @graphql-mesh/merger-bare@0.103.1
  - @graphql-mesh/merger-stitching@0.103.1
  - @graphql-mesh/store@0.102.12
  - @graphql-mesh/types@0.102.12

## 0.105.0

### Patch Changes

- Updated dependencies
  [[`ac82d44`](https://github.com/ardatan/graphql-mesh/commit/ac82d4437b3fafd6eafb21d5470cc6bae8b7b482)]:
  - @graphql-mesh/merger-stitching@0.103.0
  - @graphql-mesh/merger-bare@0.103.0
  - @graphql-mesh/runtime@0.104.0

## 0.104.12

### Patch Changes

- Updated dependencies
  [[`de41fc2`](https://github.com/ardatan/graphql-mesh/commit/de41fc2932433f8da35b9de9492720e6c8c100af),
  [`de41fc2`](https://github.com/ardatan/graphql-mesh/commit/de41fc2932433f8da35b9de9492720e6c8c100af),
  [`de41fc2`](https://github.com/ardatan/graphql-mesh/commit/de41fc2932433f8da35b9de9492720e6c8c100af),
  [`de41fc2`](https://github.com/ardatan/graphql-mesh/commit/de41fc2932433f8da35b9de9492720e6c8c100af)]:
  - @graphql-mesh/merger-stitching@0.102.11
  - @graphql-mesh/runtime@0.103.12
  - @graphql-mesh/types@0.102.11
  - @graphql-mesh/utils@0.102.11
  - @graphql-mesh/merger-bare@0.102.11
  - @graphql-mesh/cache-localforage@0.102.11
  - @graphql-mesh/store@0.102.11

## 0.104.11

### Patch Changes

- Updated dependencies
  [[`997b81c`](https://github.com/ardatan/graphql-mesh/commit/997b81c8a5d28508057806b4f16eecc5b713cf71),
  [`997b81c`](https://github.com/ardatan/graphql-mesh/commit/997b81c8a5d28508057806b4f16eecc5b713cf71),
  [`997b81c`](https://github.com/ardatan/graphql-mesh/commit/997b81c8a5d28508057806b4f16eecc5b713cf71),
  [`997b81c`](https://github.com/ardatan/graphql-mesh/commit/997b81c8a5d28508057806b4f16eecc5b713cf71)]:
  - @graphql-mesh/merger-stitching@0.102.10
  - @graphql-mesh/runtime@0.103.11
  - @graphql-mesh/types@0.102.10
  - @graphql-mesh/utils@0.102.10
  - @graphql-mesh/merger-bare@0.102.10
  - @graphql-mesh/cache-localforage@0.102.10
  - @graphql-mesh/store@0.102.10

## 0.104.10

### Patch Changes

- [#7816](https://github.com/ardatan/graphql-mesh/pull/7816)
  [`fad4d27`](https://github.com/ardatan/graphql-mesh/commit/fad4d27bfebb80a374c2041b86ffab509845effe)
  Thanks [@ardatan](https://github.com/ardatan)! - Fix subscription fields fed by webhooks and
  defined in \`additionalTypeDefs\` with \`@resolveTo\`

- Updated dependencies
  [[`fad4d27`](https://github.com/ardatan/graphql-mesh/commit/fad4d27bfebb80a374c2041b86ffab509845effe)]:
  - @graphql-mesh/utils@0.102.9
  - @graphql-mesh/cache-localforage@0.102.9
  - @graphql-mesh/merger-bare@0.102.9
  - @graphql-mesh/merger-stitching@0.102.9
  - @graphql-mesh/runtime@0.103.10
  - @graphql-mesh/store@0.102.9
  - @graphql-mesh/types@0.102.9

## 0.104.9

### Patch Changes

- Updated dependencies
  [[`518c42c`](https://github.com/ardatan/graphql-mesh/commit/518c42c5a2bee00e224df95c2beb758a28d1323c),
  [`518c42c`](https://github.com/ardatan/graphql-mesh/commit/518c42c5a2bee00e224df95c2beb758a28d1323c),
  [`359da22`](https://github.com/ardatan/graphql-mesh/commit/359da22a9785fbea4402b282a4104ff14697cc45),
  [`518c42c`](https://github.com/ardatan/graphql-mesh/commit/518c42c5a2bee00e224df95c2beb758a28d1323c),
  [`518c42c`](https://github.com/ardatan/graphql-mesh/commit/518c42c5a2bee00e224df95c2beb758a28d1323c)]:
  - @graphql-mesh/merger-stitching@0.102.8
  - @graphql-mesh/runtime@0.103.9
  - @graphql-mesh/types@0.102.8
  - @graphql-mesh/utils@0.102.8
  - @graphql-mesh/merger-bare@0.102.8
  - @graphql-mesh/cache-localforage@0.102.8
  - @graphql-mesh/store@0.102.8

## 0.104.8

### Patch Changes

- [#7781](https://github.com/ardatan/graphql-mesh/pull/7781)
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.5.5` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.5.5)
    (from `^10.5.3`, in `peerDependencies`)
- Updated dependencies
  [[`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be),
  [`0c789f3`](https://github.com/ardatan/graphql-mesh/commit/0c789f3e9764c9b1ca8418e33dfa0c11ade35efb),
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be),
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be),
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be),
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be),
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be),
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be)]:
  - @graphql-mesh/cross-helpers@0.4.7
  - @graphql-mesh/merger-bare@0.102.7
  - @graphql-mesh/merger-stitching@0.102.7
  - @graphql-mesh/runtime@0.103.8
  - @graphql-mesh/store@0.102.7
  - @graphql-mesh/types@0.102.7
  - @graphql-mesh/utils@0.102.7
  - @graphql-mesh/cache-localforage@0.102.7

## 0.104.7

### Patch Changes

- Updated dependencies
  [[`bf588d3`](https://github.com/ardatan/graphql-mesh/commit/bf588d372c0078378aaa24beea2da794af7949e6)]:
  - @graphql-mesh/utils@0.102.6
  - @graphql-mesh/cache-localforage@0.102.6
  - @graphql-mesh/merger-bare@0.102.6
  - @graphql-mesh/merger-stitching@0.102.6
  - @graphql-mesh/runtime@0.103.7
  - @graphql-mesh/store@0.102.6
  - @graphql-mesh/types@0.102.6

## 0.104.6

### Patch Changes

- Updated dependencies
  [[`7df3815`](https://github.com/ardatan/graphql-mesh/commit/7df381588b8f0934cf93d67cb9ac6268295f990e)]:
  - @graphql-mesh/runtime@0.103.6

## 0.104.5

### Patch Changes

- Updated dependencies
  [[`3bf14b3`](https://github.com/ardatan/graphql-mesh/commit/3bf14b33ee621cce004a329928b8a04a68218016),
  [`b7f6ebf`](https://github.com/ardatan/graphql-mesh/commit/b7f6ebfa077957c3a1ecad1fed449e972cb09ae0),
  [`0a3e52c`](https://github.com/ardatan/graphql-mesh/commit/0a3e52c2ad2941e7c48f0e80706db41644797c2d)]:
  - @graphql-mesh/utils@0.102.5
  - @graphql-mesh/cache-localforage@0.102.5
  - @graphql-mesh/merger-bare@0.102.5
  - @graphql-mesh/merger-stitching@0.102.5
  - @graphql-mesh/runtime@0.103.5
  - @graphql-mesh/store@0.102.5
  - @graphql-mesh/types@0.102.5

## 0.104.4

### Patch Changes

- Updated dependencies
  [[`edbc074`](https://github.com/ardatan/graphql-mesh/commit/edbc074523ebc86114bb3342f86b7bcd9268d005),
  [`edbc074`](https://github.com/ardatan/graphql-mesh/commit/edbc074523ebc86114bb3342f86b7bcd9268d005),
  [`edbc074`](https://github.com/ardatan/graphql-mesh/commit/edbc074523ebc86114bb3342f86b7bcd9268d005),
  [`edbc074`](https://github.com/ardatan/graphql-mesh/commit/edbc074523ebc86114bb3342f86b7bcd9268d005)]:
  - @graphql-mesh/merger-stitching@0.102.4
  - @graphql-mesh/runtime@0.103.4
  - @graphql-mesh/types@0.102.4
  - @graphql-mesh/utils@0.102.4
  - @graphql-mesh/merger-bare@0.102.4
  - @graphql-mesh/cache-localforage@0.102.4
  - @graphql-mesh/store@0.102.4

## 0.104.3

### Patch Changes

- Updated dependencies
  [[`14ec31f`](https://github.com/ardatan/graphql-mesh/commit/14ec31f95bc06e9a3d06fae387fc40cc534e01f4),
  [`14ec31f`](https://github.com/ardatan/graphql-mesh/commit/14ec31f95bc06e9a3d06fae387fc40cc534e01f4),
  [`14ec31f`](https://github.com/ardatan/graphql-mesh/commit/14ec31f95bc06e9a3d06fae387fc40cc534e01f4),
  [`14ec31f`](https://github.com/ardatan/graphql-mesh/commit/14ec31f95bc06e9a3d06fae387fc40cc534e01f4)]:
  - @graphql-mesh/merger-stitching@0.102.3
  - @graphql-mesh/runtime@0.103.3
  - @graphql-mesh/types@0.102.3
  - @graphql-mesh/utils@0.102.3
  - @graphql-mesh/merger-bare@0.102.3
  - @graphql-mesh/cache-localforage@0.102.3
  - @graphql-mesh/store@0.102.3

## 0.104.2

### Patch Changes

- Updated dependencies
  [[`5d95aad`](https://github.com/ardatan/graphql-mesh/commit/5d95aad185448e8e3a004a08e364f98ee9bbee2a)]:
  - @graphql-mesh/utils@0.102.2
  - @graphql-mesh/cache-localforage@0.102.2
  - @graphql-mesh/merger-bare@0.102.2
  - @graphql-mesh/merger-stitching@0.102.2
  - @graphql-mesh/runtime@0.103.2
  - @graphql-mesh/store@0.102.2
  - @graphql-mesh/types@0.102.2

## 0.104.1

### Patch Changes

- Updated dependencies
  [[`e49a7e6`](https://github.com/ardatan/graphql-mesh/commit/e49a7e69475b652a53a0f289a44247e8b7ea96de)]:
  - @graphql-mesh/utils@0.102.1
  - @graphql-mesh/cache-localforage@0.102.1
  - @graphql-mesh/merger-bare@0.102.1
  - @graphql-mesh/merger-stitching@0.102.1
  - @graphql-mesh/runtime@0.103.1
  - @graphql-mesh/store@0.102.1
  - @graphql-mesh/types@0.102.1

## 0.104.0

### Patch Changes

- Updated dependencies
  [[`db41f96`](https://github.com/ardatan/graphql-mesh/commit/db41f96b392de95d5f3aff958df399bf58575373)]:
  - @graphql-mesh/types@0.102.0
  - @graphql-mesh/runtime@0.103.0
  - @graphql-mesh/utils@0.102.0
  - @graphql-mesh/cache-localforage@0.102.0
  - @graphql-mesh/merger-bare@0.102.0
  - @graphql-mesh/merger-stitching@0.102.0
  - @graphql-mesh/store@0.102.0

## 0.103.1

### Patch Changes

- Updated dependencies
  [[`edf3983`](https://github.com/ardatan/graphql-mesh/commit/edf3983cd63f63c03a830fdc674e0665ded8d22b)]:
  - @graphql-mesh/merger-bare@0.101.1

## 0.103.0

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
  [`190e9ec`](https://github.com/ardatan/graphql-mesh/commit/190e9ece9bc050a0564f3b5292ab5229e63d40a6),
  [`9eead57`](https://github.com/ardatan/graphql-mesh/commit/9eead5778ec525b6e03a9d1192c8e2f60cc4a874),
  [`d784488`](https://github.com/ardatan/graphql-mesh/commit/d784488dcf04b3b0bf32f386baf8b48e1f20d27e),
  [`190e9ec`](https://github.com/ardatan/graphql-mesh/commit/190e9ece9bc050a0564f3b5292ab5229e63d40a6),
  [`d784488`](https://github.com/ardatan/graphql-mesh/commit/d784488dcf04b3b0bf32f386baf8b48e1f20d27e),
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
  - @graphql-mesh/merger-bare@0.101.0
  - @graphql-mesh/merger-stitching@0.101.0
  - @graphql-mesh/runtime@0.102.0
  - @graphql-mesh/store@0.101.0
  - @graphql-mesh/types@0.101.0
  - @graphql-mesh/utils@0.101.0
  - @graphql-mesh/cache-localforage@0.101.0

## 0.102.0

### Patch Changes

- [#7477](https://github.com/ardatan/graphql-mesh/pull/7477)
  [`c06a048`](https://github.com/ardatan/graphql-mesh/commit/c06a0482e7431683f0b75fde3aebbb97aca00c4c)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.3.4` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.3.4)
    (from `^10.2.3`, in `peerDependencies`)
- Updated dependencies
  [[`c06a048`](https://github.com/ardatan/graphql-mesh/commit/c06a0482e7431683f0b75fde3aebbb97aca00c4c),
  [`c06a048`](https://github.com/ardatan/graphql-mesh/commit/c06a0482e7431683f0b75fde3aebbb97aca00c4c),
  [`c06a048`](https://github.com/ardatan/graphql-mesh/commit/c06a0482e7431683f0b75fde3aebbb97aca00c4c),
  [`c06a048`](https://github.com/ardatan/graphql-mesh/commit/c06a0482e7431683f0b75fde3aebbb97aca00c4c),
  [`c06a048`](https://github.com/ardatan/graphql-mesh/commit/c06a0482e7431683f0b75fde3aebbb97aca00c4c),
  [`c06a048`](https://github.com/ardatan/graphql-mesh/commit/c06a0482e7431683f0b75fde3aebbb97aca00c4c),
  [`c06a048`](https://github.com/ardatan/graphql-mesh/commit/c06a0482e7431683f0b75fde3aebbb97aca00c4c),
  [`a324c5e`](https://github.com/ardatan/graphql-mesh/commit/a324c5ef300c25dcfa265f3457453b50af0b83e7),
  [`4d1eb28`](https://github.com/ardatan/graphql-mesh/commit/4d1eb285c2b703c5f80473ad0f316004306fac7f),
  [`a324c5e`](https://github.com/ardatan/graphql-mesh/commit/a324c5ef300c25dcfa265f3457453b50af0b83e7)]:
  - @graphql-mesh/cross-helpers@0.4.5
  - @graphql-mesh/merger-bare@0.100.0
  - @graphql-mesh/merger-stitching@0.100.0
  - @graphql-mesh/runtime@0.101.0
  - @graphql-mesh/store@0.100.0
  - @graphql-mesh/types@0.100.0
  - @graphql-mesh/utils@0.100.0
  - @graphql-mesh/cache-localforage@0.100.0

## 0.101.8

### Patch Changes

- Updated dependencies
  [[`a1bfc49`](https://github.com/ardatan/graphql-mesh/commit/a1bfc492ac3378f22b79a51824407e776b496a84)]:
  - @graphql-mesh/types@0.99.7
  - @graphql-mesh/cache-localforage@0.99.7
  - @graphql-mesh/merger-bare@0.99.7
  - @graphql-mesh/merger-stitching@0.99.7
  - @graphql-mesh/runtime@0.100.8
  - @graphql-mesh/store@0.99.7
  - @graphql-mesh/utils@0.99.7

## 0.101.7

### Patch Changes

- Updated dependencies
  [[`6c67e77`](https://github.com/ardatan/graphql-mesh/commit/6c67e77d3c308615a733577293ecb6dd55793aeb),
  [`6c67e77`](https://github.com/ardatan/graphql-mesh/commit/6c67e77d3c308615a733577293ecb6dd55793aeb),
  [`6c67e77`](https://github.com/ardatan/graphql-mesh/commit/6c67e77d3c308615a733577293ecb6dd55793aeb),
  [`6c67e77`](https://github.com/ardatan/graphql-mesh/commit/6c67e77d3c308615a733577293ecb6dd55793aeb),
  [`6c67e77`](https://github.com/ardatan/graphql-mesh/commit/6c67e77d3c308615a733577293ecb6dd55793aeb)]:
  - @graphql-mesh/merger-stitching@0.99.6
  - @graphql-mesh/runtime@0.100.7
  - @graphql-mesh/types@0.99.6
  - @graphql-mesh/utils@0.99.6
  - @graphql-mesh/merger-bare@0.99.6
  - @graphql-mesh/cache-localforage@0.99.6
  - @graphql-mesh/store@0.99.6

## 0.101.6

### Patch Changes

- Updated dependencies
  [[`f5214eb`](https://github.com/ardatan/graphql-mesh/commit/f5214eb67e6a4fb702695207968d66cef03ca4dd)]:
  - @graphql-mesh/runtime@0.100.6

## 0.101.5

### Patch Changes

- Updated dependencies
  [[`33c23e8`](https://github.com/ardatan/graphql-mesh/commit/33c23e83a60328df806a8adc8d262a0c6de7e5a4)]:
  - @graphql-mesh/utils@0.99.5
  - @graphql-mesh/cache-localforage@0.99.5
  - @graphql-mesh/merger-bare@0.99.5
  - @graphql-mesh/merger-stitching@0.99.5
  - @graphql-mesh/runtime@0.100.5
  - @graphql-mesh/store@0.99.5
  - @graphql-mesh/types@0.99.5

## 0.101.4

### Patch Changes

- Updated dependencies
  [[`597e790`](https://github.com/ardatan/graphql-mesh/commit/597e7905e542be06e7f576d8ffde3f94d7b0630b),
  [`597e790`](https://github.com/ardatan/graphql-mesh/commit/597e7905e542be06e7f576d8ffde3f94d7b0630b)]:
  - @graphql-mesh/utils@0.99.4
  - @graphql-mesh/cache-localforage@0.99.4
  - @graphql-mesh/merger-bare@0.99.4
  - @graphql-mesh/merger-stitching@0.99.4
  - @graphql-mesh/runtime@0.100.4
  - @graphql-mesh/store@0.99.4
  - @graphql-mesh/types@0.99.4

## 0.101.3

### Patch Changes

- Updated dependencies
  [[`5e5dec5`](https://github.com/ardatan/graphql-mesh/commit/5e5dec51b571df8d23a4379f61fd7fbd7a3df58e),
  [`5e5dec5`](https://github.com/ardatan/graphql-mesh/commit/5e5dec51b571df8d23a4379f61fd7fbd7a3df58e)]:
  - @graphql-mesh/utils@0.99.3
  - @graphql-mesh/cache-localforage@0.99.3
  - @graphql-mesh/merger-bare@0.99.3
  - @graphql-mesh/merger-stitching@0.99.3
  - @graphql-mesh/runtime@0.100.3
  - @graphql-mesh/store@0.99.3
  - @graphql-mesh/types@0.99.3

## 0.101.2

### Patch Changes

- Updated dependencies
  [[`4bc495c`](https://github.com/ardatan/graphql-mesh/commit/4bc495c03493f18c85e11f3f5fb54b3c35d16d8e),
  [`4bc495c`](https://github.com/ardatan/graphql-mesh/commit/4bc495c03493f18c85e11f3f5fb54b3c35d16d8e),
  [`4bc495c`](https://github.com/ardatan/graphql-mesh/commit/4bc495c03493f18c85e11f3f5fb54b3c35d16d8e),
  [`4bc495c`](https://github.com/ardatan/graphql-mesh/commit/4bc495c03493f18c85e11f3f5fb54b3c35d16d8e)]:
  - @graphql-mesh/merger-stitching@0.99.2
  - @graphql-mesh/runtime@0.100.2
  - @graphql-mesh/types@0.99.2
  - @graphql-mesh/utils@0.99.2
  - @graphql-mesh/merger-bare@0.99.2
  - @graphql-mesh/cache-localforage@0.99.2
  - @graphql-mesh/store@0.99.2

## 0.101.1

### Patch Changes

- Updated dependencies
  [[`7800514`](https://github.com/ardatan/graphql-mesh/commit/780051468203f3e82e7fee4ac40ce8b8a2cb10a3),
  [`7800514`](https://github.com/ardatan/graphql-mesh/commit/780051468203f3e82e7fee4ac40ce8b8a2cb10a3),
  [`7800514`](https://github.com/ardatan/graphql-mesh/commit/780051468203f3e82e7fee4ac40ce8b8a2cb10a3),
  [`7800514`](https://github.com/ardatan/graphql-mesh/commit/780051468203f3e82e7fee4ac40ce8b8a2cb10a3)]:
  - @graphql-mesh/merger-stitching@0.99.1
  - @graphql-mesh/runtime@0.100.1
  - @graphql-mesh/types@0.99.1
  - @graphql-mesh/utils@0.99.1
  - @graphql-mesh/merger-bare@0.99.1
  - @graphql-mesh/cache-localforage@0.99.1
  - @graphql-mesh/store@0.99.1

## 0.101.0

### Patch Changes

- Updated dependencies
  [[`a8e3f00`](https://github.com/ardatan/graphql-mesh/commit/a8e3f003264f2a4703a35a08667818fa8800dc00),
  [`a8e3f00`](https://github.com/ardatan/graphql-mesh/commit/a8e3f003264f2a4703a35a08667818fa8800dc00)]:
  - @graphql-mesh/utils@0.99.0
  - @graphql-mesh/cache-localforage@0.99.0
  - @graphql-mesh/merger-bare@0.99.0
  - @graphql-mesh/merger-stitching@0.99.0
  - @graphql-mesh/runtime@0.100.0
  - @graphql-mesh/store@0.99.0
  - @graphql-mesh/types@0.99.0

## 0.100.12

### Patch Changes

- [#7185](https://github.com/ardatan/graphql-mesh/pull/7185)
  [`0d916a4`](https://github.com/ardatan/graphql-mesh/commit/0d916a4b4603ca57a383337f42c51ef8d5f4ae3d)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.2.3` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.2.3)
    (from `^10.2.1`, in `peerDependencies`)
- Updated dependencies
  [[`0d916a4`](https://github.com/ardatan/graphql-mesh/commit/0d916a4b4603ca57a383337f42c51ef8d5f4ae3d),
  [`0d916a4`](https://github.com/ardatan/graphql-mesh/commit/0d916a4b4603ca57a383337f42c51ef8d5f4ae3d),
  [`0d916a4`](https://github.com/ardatan/graphql-mesh/commit/0d916a4b4603ca57a383337f42c51ef8d5f4ae3d),
  [`0d916a4`](https://github.com/ardatan/graphql-mesh/commit/0d916a4b4603ca57a383337f42c51ef8d5f4ae3d),
  [`0d916a4`](https://github.com/ardatan/graphql-mesh/commit/0d916a4b4603ca57a383337f42c51ef8d5f4ae3d),
  [`0d916a4`](https://github.com/ardatan/graphql-mesh/commit/0d916a4b4603ca57a383337f42c51ef8d5f4ae3d),
  [`0d916a4`](https://github.com/ardatan/graphql-mesh/commit/0d916a4b4603ca57a383337f42c51ef8d5f4ae3d),
  [`8a04cf7`](https://github.com/ardatan/graphql-mesh/commit/8a04cf7abff41122d5268c57acfb26e97712730b)]:
  - @graphql-mesh/cross-helpers@0.4.4
  - @graphql-mesh/merger-bare@0.98.10
  - @graphql-mesh/merger-stitching@0.98.10
  - @graphql-mesh/runtime@0.99.12
  - @graphql-mesh/store@0.98.10
  - @graphql-mesh/types@0.98.10
  - @graphql-mesh/utils@0.98.10
  - @graphql-mesh/cache-localforage@0.98.10

## 0.100.11

### Patch Changes

- Updated dependencies
  [[`f985978`](https://github.com/ardatan/graphql-mesh/commit/f9859784ad854207e4d32bda11c904b5301610ee),
  [`7544594`](https://github.com/ardatan/graphql-mesh/commit/75445949f91f225ffed15491b8040b61ec4cf3ae)]:
  - @graphql-mesh/utils@0.98.9
  - @graphql-mesh/runtime@0.99.11
  - @graphql-mesh/cache-localforage@0.98.9
  - @graphql-mesh/merger-bare@0.98.9
  - @graphql-mesh/merger-stitching@0.98.9
  - @graphql-mesh/store@0.98.9
  - @graphql-mesh/types@0.98.9

## 0.100.10

### Patch Changes

- Updated dependencies
  [[`6a99c52`](https://github.com/ardatan/graphql-mesh/commit/6a99c52644a399f9992487faa549907e36c73b9a)]:
  - @graphql-mesh/runtime@0.99.10

## 0.100.9

### Patch Changes

- [#7118](https://github.com/ardatan/graphql-mesh/pull/7118)
  [`4c75671`](https://github.com/ardatan/graphql-mesh/commit/4c756717247eb0a8f3431e31e6c86fc97297bd32)
  Thanks [@kamilkowalski](https://github.com/kamilkowalski)! - `logger` configuration option only
  accepts a string

- Updated dependencies
  [[`88d6232`](https://github.com/ardatan/graphql-mesh/commit/88d623289e187435ddc88bbe3f4623a727101207),
  [`b5bf97c`](https://github.com/ardatan/graphql-mesh/commit/b5bf97c6fd92dbfa9ed88e03003910a1247149a0),
  [`4c75671`](https://github.com/ardatan/graphql-mesh/commit/4c756717247eb0a8f3431e31e6c86fc97297bd32),
  [`88d6232`](https://github.com/ardatan/graphql-mesh/commit/88d623289e187435ddc88bbe3f4623a727101207),
  [`88d6232`](https://github.com/ardatan/graphql-mesh/commit/88d623289e187435ddc88bbe3f4623a727101207)]:
  - @graphql-mesh/utils@0.98.8
  - @graphql-mesh/types@0.98.8
  - @graphql-mesh/runtime@0.99.9
  - @graphql-mesh/cache-localforage@0.98.8
  - @graphql-mesh/merger-bare@0.98.8
  - @graphql-mesh/merger-stitching@0.98.8
  - @graphql-mesh/store@0.98.8

## 0.100.8

### Patch Changes

- Updated dependencies
  [[`19e90eb`](https://github.com/ardatan/graphql-mesh/commit/19e90ebc82b6636b9e89118efe672b67459514c1)]:
  - @graphql-mesh/store@0.98.7
  - @graphql-mesh/merger-stitching@0.98.7
  - @graphql-mesh/types@0.98.7
  - @graphql-mesh/merger-bare@0.98.7
  - @graphql-mesh/cache-localforage@0.98.7
  - @graphql-mesh/runtime@0.99.8
  - @graphql-mesh/utils@0.98.7

## 0.100.7

### Patch Changes

- [#7030](https://github.com/ardatan/graphql-mesh/pull/7030)
  [`270679b`](https://github.com/ardatan/graphql-mesh/commit/270679bb81046727ffe417800cbaa9924fb1bf5c)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.2.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.2.1)
    (from `^10.2.0`, in `peerDependencies`)
- Updated dependencies
  [[`270679b`](https://github.com/ardatan/graphql-mesh/commit/270679bb81046727ffe417800cbaa9924fb1bf5c),
  [`270679b`](https://github.com/ardatan/graphql-mesh/commit/270679bb81046727ffe417800cbaa9924fb1bf5c),
  [`270679b`](https://github.com/ardatan/graphql-mesh/commit/270679bb81046727ffe417800cbaa9924fb1bf5c),
  [`270679b`](https://github.com/ardatan/graphql-mesh/commit/270679bb81046727ffe417800cbaa9924fb1bf5c),
  [`e569774`](https://github.com/ardatan/graphql-mesh/commit/e569774dd6491dd64093323b751f4926cf428932),
  [`270679b`](https://github.com/ardatan/graphql-mesh/commit/270679bb81046727ffe417800cbaa9924fb1bf5c),
  [`270679b`](https://github.com/ardatan/graphql-mesh/commit/270679bb81046727ffe417800cbaa9924fb1bf5c),
  [`270679b`](https://github.com/ardatan/graphql-mesh/commit/270679bb81046727ffe417800cbaa9924fb1bf5c)]:
  - @graphql-mesh/cross-helpers@0.4.3
  - @graphql-mesh/merger-bare@0.98.6
  - @graphql-mesh/merger-stitching@0.98.6
  - @graphql-mesh/runtime@0.99.7
  - @graphql-mesh/store@0.98.6
  - @graphql-mesh/types@0.98.6
  - @graphql-mesh/utils@0.98.6
  - @graphql-mesh/cache-localforage@0.98.6

## 0.100.6

### Patch Changes

- Updated dependencies
  [[`c4d2249`](https://github.com/ardatan/graphql-mesh/commit/c4d22497b4249f9a0969e1d01efbe0721774ce73)]:
  - @graphql-mesh/utils@0.98.5
  - @graphql-mesh/cache-localforage@0.98.5
  - @graphql-mesh/merger-bare@0.98.5
  - @graphql-mesh/merger-stitching@0.98.5
  - @graphql-mesh/runtime@0.99.6
  - @graphql-mesh/store@0.98.5
  - @graphql-mesh/types@0.98.5

## 0.100.5

### Patch Changes

- Updated dependencies
  [[`fb59244`](https://github.com/ardatan/graphql-mesh/commit/fb592447c12950582881b24c0ca035a34d2ca48c)]:
  - @graphql-mesh/merger-stitching@0.98.4
  - @graphql-mesh/runtime@0.99.5
  - @graphql-mesh/types@0.98.4
  - @graphql-mesh/utils@0.98.4
  - @graphql-mesh/merger-bare@0.98.4
  - @graphql-mesh/cache-localforage@0.98.4
  - @graphql-mesh/store@0.98.4

## 0.100.4

### Patch Changes

- Updated dependencies
  [[`d9b5137`](https://github.com/ardatan/graphql-mesh/commit/d9b513704f7083d523f03d1dbb379a5fb27580c4)]:
  - @graphql-mesh/runtime@0.99.4

## 0.100.3

### Patch Changes

- Updated dependencies
  [[`c47b2aa`](https://github.com/ardatan/graphql-mesh/commit/c47b2aa8c225f04157c1391c638f866bb01edffa)]:
  - @graphql-mesh/merger-stitching@0.98.3
  - @graphql-mesh/runtime@0.99.3
  - @graphql-mesh/types@0.98.3
  - @graphql-mesh/utils@0.98.3
  - @graphql-mesh/merger-bare@0.98.3
  - @graphql-mesh/cache-localforage@0.98.3
  - @graphql-mesh/store@0.98.3

## 0.100.2

### Patch Changes

- [`96dd11d`](https://github.com/ardatan/graphql-mesh/commit/96dd11d3c5b70a4971e56d47c8b200d4dc980f38)
  Thanks [@ardatan](https://github.com/ardatan)! - Bump GraphQL Tools versions

- Updated dependencies
  [[`96dd11d`](https://github.com/ardatan/graphql-mesh/commit/96dd11d3c5b70a4971e56d47c8b200d4dc980f38)]:
  - @graphql-mesh/merger-stitching@0.98.2
  - @graphql-mesh/merger-bare@0.98.2
  - @graphql-mesh/runtime@0.99.2
  - @graphql-mesh/cross-helpers@0.4.2
  - @graphql-mesh/store@0.98.2
  - @graphql-mesh/types@0.98.2
  - @graphql-mesh/utils@0.98.2
  - @graphql-mesh/cache-localforage@0.98.2

## 0.100.1

### Patch Changes

- Updated dependencies
  [[`6044b7f`](https://github.com/ardatan/graphql-mesh/commit/6044b7f8bd72ee3d4460d9f09f303ea6fc4e007b)]:
  - @graphql-mesh/types@0.98.1
  - @graphql-mesh/runtime@0.99.1
  - @graphql-mesh/utils@0.98.1
  - @graphql-mesh/cache-localforage@0.98.1
  - @graphql-mesh/merger-bare@0.98.1
  - @graphql-mesh/merger-stitching@0.98.1
  - @graphql-mesh/store@0.98.1

## 0.100.0

### Patch Changes

- Updated dependencies
  [[`2fcadce`](https://github.com/ardatan/graphql-mesh/commit/2fcadce67b9acbcab2a14aa9ea57dbb84101f0b5),
  [`2fcadce`](https://github.com/ardatan/graphql-mesh/commit/2fcadce67b9acbcab2a14aa9ea57dbb84101f0b5),
  [`2fcadce`](https://github.com/ardatan/graphql-mesh/commit/2fcadce67b9acbcab2a14aa9ea57dbb84101f0b5),
  [`2fcadce`](https://github.com/ardatan/graphql-mesh/commit/2fcadce67b9acbcab2a14aa9ea57dbb84101f0b5),
  [`6399add`](https://github.com/ardatan/graphql-mesh/commit/6399addeeca2d5cf0bf545c537d01c784de65e84),
  [`7881346`](https://github.com/ardatan/graphql-mesh/commit/78813467cf0e2c988a55cdf1225ff60c4690ede8),
  [`666b79c`](https://github.com/ardatan/graphql-mesh/commit/666b79c5bd03f86da29b479b5902741b5ad506e8),
  [`6399add`](https://github.com/ardatan/graphql-mesh/commit/6399addeeca2d5cf0bf545c537d01c784de65e84)]:
  - @graphql-mesh/merger-stitching@0.98.0
  - @graphql-mesh/runtime@0.99.0
  - @graphql-mesh/types@0.98.0
  - @graphql-mesh/utils@0.98.0
  - @graphql-mesh/merger-bare@0.98.0
  - @graphql-mesh/cache-localforage@0.98.0
  - @graphql-mesh/store@0.98.0

## 0.99.9

### Patch Changes

- Updated dependencies
  [[`afe0cc5`](https://github.com/ardatan/graphql-mesh/commit/afe0cc5ddfc7a1291dc878c61793b58850ae848b)]:
  - @graphql-mesh/runtime@0.98.8

## 0.99.8

### Patch Changes

- Updated dependencies
  [[`c008dda`](https://github.com/ardatan/graphql-mesh/commit/c008ddae4bd617497a2a9bd70e8c90667c2b1ddc)]:
  - @graphql-mesh/runtime@0.98.7

## 0.99.7

### Patch Changes

- Updated dependencies
  [[`52f74e7`](https://github.com/ardatan/graphql-mesh/commit/52f74e75219a32d30dea693a571c64c9c7519eb6)]:
  - @graphql-mesh/types@0.97.5
  - @graphql-mesh/cache-localforage@0.97.5
  - @graphql-mesh/merger-bare@0.97.6
  - @graphql-mesh/merger-stitching@0.97.6
  - @graphql-mesh/runtime@0.98.6
  - @graphql-mesh/store@0.97.5
  - @graphql-mesh/utils@0.97.5

## 0.99.6

### Patch Changes

- Updated dependencies
  [[`722fbb7`](https://github.com/ardatan/graphql-mesh/commit/722fbb76976428ffd4b09c513538cd757da43470)]:
  - @graphql-mesh/merger-stitching@0.97.5
  - @graphql-mesh/merger-bare@0.97.5

## 0.99.5

### Patch Changes

- Updated dependencies
  [[`18e0d49`](https://github.com/ardatan/graphql-mesh/commit/18e0d495053f0b67fd1ba488270318e5d11309f8)]:
  - @graphql-mesh/runtime@0.98.5

## 0.99.4

### Patch Changes

- Updated dependencies
  [[`e2fb7ed`](https://github.com/ardatan/graphql-mesh/commit/e2fb7edb8b02a53fa6f1b1f1fba629ea7c84488f),
  [`e2fb7ed`](https://github.com/ardatan/graphql-mesh/commit/e2fb7edb8b02a53fa6f1b1f1fba629ea7c84488f),
  [`ff33394`](https://github.com/ardatan/graphql-mesh/commit/ff3339451d8911f9b9265e158ad86844648ee12f)]:
  - @graphql-mesh/utils@0.97.4
  - @graphql-mesh/types@0.97.4
  - @graphql-mesh/cache-localforage@0.97.4
  - @graphql-mesh/merger-bare@0.97.4
  - @graphql-mesh/merger-stitching@0.97.4
  - @graphql-mesh/runtime@0.98.4
  - @graphql-mesh/store@0.97.4

## 0.99.3

### Patch Changes

- Updated dependencies
  [[`57f4a60`](https://github.com/ardatan/graphql-mesh/commit/57f4a601c1f9819937c784ab9aae68f3368cbefd)]:
  - @graphql-mesh/types@0.97.3
  - @graphql-mesh/cache-localforage@0.97.3
  - @graphql-mesh/merger-bare@0.97.3
  - @graphql-mesh/merger-stitching@0.97.3
  - @graphql-mesh/runtime@0.98.3
  - @graphql-mesh/store@0.97.3
  - @graphql-mesh/utils@0.97.3

## 0.99.2

### Patch Changes

- Updated dependencies
  [[`7a712ab`](https://github.com/ardatan/graphql-mesh/commit/7a712ab915ac3216765951080e689d510b5682a6)]:
  - @graphql-mesh/types@0.97.2
  - @graphql-mesh/cache-localforage@0.97.2
  - @graphql-mesh/merger-bare@0.97.2
  - @graphql-mesh/merger-stitching@0.97.2
  - @graphql-mesh/runtime@0.98.2
  - @graphql-mesh/store@0.97.2
  - @graphql-mesh/utils@0.97.2

## 0.99.1

### Patch Changes

- Updated dependencies
  [[`dbaf72c`](https://github.com/ardatan/graphql-mesh/commit/dbaf72c4520f64524dce14b798019639c4d57020)]:
  - @graphql-mesh/types@0.97.1
  - @graphql-mesh/cache-localforage@0.97.1
  - @graphql-mesh/merger-bare@0.97.1
  - @graphql-mesh/merger-stitching@0.97.1
  - @graphql-mesh/runtime@0.98.1
  - @graphql-mesh/store@0.97.1
  - @graphql-mesh/utils@0.97.1

## 0.99.0

### Patch Changes

- Updated dependencies
  [[`ef370cf`](https://github.com/ardatan/graphql-mesh/commit/ef370cf676ab812a89627b5320c8d9ad383894a8),
  [`92dce67`](https://github.com/ardatan/graphql-mesh/commit/92dce67df35d70001ca9c818870a85256175279a),
  [`70b05a2`](https://github.com/ardatan/graphql-mesh/commit/70b05a20a948b5ebed5306c14710c8839225cdad)]:
  - @graphql-mesh/merger-bare@0.97.0
  - @graphql-mesh/types@0.97.0
  - @graphql-mesh/utils@0.97.0
  - @graphql-mesh/cache-localforage@0.97.0
  - @graphql-mesh/merger-stitching@0.97.0
  - @graphql-mesh/runtime@0.98.0
  - @graphql-mesh/store@0.97.0

## 0.98.7

### Patch Changes

- Updated dependencies
  [[`0f274ef`](https://github.com/ardatan/graphql-mesh/commit/0f274ef8177068da65e50e08607998d0ed63e8b9)]:
  - @graphql-mesh/utils@0.96.6
  - @graphql-mesh/cache-localforage@0.96.6
  - @graphql-mesh/merger-bare@0.96.6
  - @graphql-mesh/merger-stitching@0.96.6
  - @graphql-mesh/runtime@0.97.7
  - @graphql-mesh/store@0.96.6
  - @graphql-mesh/types@0.96.6

## 0.98.6

### Patch Changes

- Updated dependencies
  [[`89d8dd6`](https://github.com/ardatan/graphql-mesh/commit/89d8dd6dde4b74a9c3edb3438ef23f2498d94276),
  [`4b3ea1d`](https://github.com/ardatan/graphql-mesh/commit/4b3ea1d4ac804341d8dcae289ec1eac37026b908)]:
  - @graphql-mesh/runtime@0.97.6
  - @graphql-mesh/types@0.96.5
  - @graphql-mesh/cache-localforage@0.96.5
  - @graphql-mesh/merger-bare@0.96.5
  - @graphql-mesh/merger-stitching@0.96.5
  - @graphql-mesh/store@0.96.5
  - @graphql-mesh/utils@0.96.5

## 0.98.5

### Patch Changes

- [#6505](https://github.com/ardatan/graphql-mesh/pull/6505)
  [`ae7b085`](https://github.com/ardatan/graphql-mesh/commit/ae7b085e93ba911f03bbfd2a15ff9ca8be9f4de8)
  Thanks [@EmrysMyrddin](https://github.com/EmrysMyrddin)! - Allow to configure persisted operations
  behaviour

- Updated dependencies
  [[`ae7b085`](https://github.com/ardatan/graphql-mesh/commit/ae7b085e93ba911f03bbfd2a15ff9ca8be9f4de8)]:
  - @graphql-mesh/types@0.96.4
  - @graphql-mesh/cache-localforage@0.96.4
  - @graphql-mesh/merger-bare@0.96.4
  - @graphql-mesh/merger-stitching@0.96.4
  - @graphql-mesh/runtime@0.97.5
  - @graphql-mesh/store@0.96.4
  - @graphql-mesh/utils@0.96.4

## 0.98.4

### Patch Changes

- Updated dependencies
  [[`ac26793`](https://github.com/ardatan/graphql-mesh/commit/ac26793e59f76f0839b61a8030e0eefc7383e640)]:
  - @graphql-mesh/types@0.96.3
  - @graphql-mesh/cache-localforage@0.96.3
  - @graphql-mesh/merger-bare@0.96.3
  - @graphql-mesh/merger-stitching@0.96.3
  - @graphql-mesh/runtime@0.97.4
  - @graphql-mesh/store@0.96.3
  - @graphql-mesh/utils@0.96.3

## 0.98.3

### Patch Changes

- [#6264](https://github.com/ardatan/graphql-mesh/pull/6264)
  [`4fac014`](https://github.com/ardatan/graphql-mesh/commit/4fac01400544bc6e8b2a4ae55f1a4dd4771bbc5c)
  Thanks [@ardatan](https://github.com/ardatan)! - Implement polling

- Updated dependencies
  [[`d758afa`](https://github.com/ardatan/graphql-mesh/commit/d758afa7da55cf3ed6b4ed9e8cccfd0ed67fe658),
  [`4fac014`](https://github.com/ardatan/graphql-mesh/commit/4fac01400544bc6e8b2a4ae55f1a4dd4771bbc5c)]:
  - @graphql-mesh/types@0.96.2
  - @graphql-mesh/merger-bare@0.96.2
  - @graphql-mesh/store@0.96.2
  - @graphql-mesh/cache-localforage@0.96.2
  - @graphql-mesh/merger-stitching@0.96.2
  - @graphql-mesh/runtime@0.97.3
  - @graphql-mesh/utils@0.96.2

## 0.98.2

### Patch Changes

- Updated dependencies
  [[`865adb8`](https://github.com/ardatan/graphql-mesh/commit/865adb812c2dd12496d0ef296632bfa6e3e4012f),
  [`0825974`](https://github.com/ardatan/graphql-mesh/commit/08259742cf6ef1243e1d4124e90d91af0c05d383)]:
  - @graphql-mesh/merger-bare@0.96.1
  - @graphql-mesh/store@0.96.1
  - @graphql-mesh/merger-stitching@0.96.1
  - @graphql-mesh/types@0.96.1
  - @graphql-mesh/cache-localforage@0.96.1
  - @graphql-mesh/runtime@0.97.2
  - @graphql-mesh/utils@0.96.1

## 0.98.1

### Patch Changes

- Updated dependencies
  [[`730398204`](https://github.com/ardatan/graphql-mesh/commit/730398204176837acb13f2c0cf1e22a64c56bde9),
  [`0c4940802`](https://github.com/ardatan/graphql-mesh/commit/0c49408027896e99537683ee063231c5c0ac0a1b)]:
  - @graphql-mesh/runtime@0.97.1

## 0.98.0

### Patch Changes

- Updated dependencies
  [[`5c6a8f784`](https://github.com/ardatan/graphql-mesh/commit/5c6a8f784a787641b90349e584b49de629cc41ff)]:
  - @graphql-mesh/types@0.96.0
  - @graphql-mesh/cache-localforage@0.96.0
  - @graphql-mesh/merger-bare@0.96.0
  - @graphql-mesh/merger-stitching@0.96.0
  - @graphql-mesh/runtime@0.97.0
  - @graphql-mesh/store@0.96.0
  - @graphql-mesh/utils@0.96.0

## 0.97.15

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.96.13
  - @graphql-mesh/utils@0.95.8
  - @graphql-mesh/cache-localforage@0.95.8
  - @graphql-mesh/merger-bare@0.95.8
  - @graphql-mesh/merger-stitching@0.95.8
  - @graphql-mesh/store@0.95.8
  - @graphql-mesh/types@0.95.8

## 0.97.14

### Patch Changes

- [#6094](https://github.com/Urigo/graphql-mesh/pull/6094)
  [`7c509bf2d`](https://github.com/Urigo/graphql-mesh/commit/7c509bf2d9f110ca0da0984d4bed783c3b267458)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-yoga/plugin-persisted-operations@^3.0.0` ↗︎](https://www.npmjs.com/package/@graphql-yoga/plugin-persisted-operations/v/3.0.0)
    (from `^2.0.3`, in `dependencies`)

- [#6103](https://github.com/Urigo/graphql-mesh/pull/6103)
  [`c859f220b`](https://github.com/Urigo/graphql-mesh/commit/c859f220bc3f7db125511a7b655c8688efe2b14b)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@envelop/core@^5.0.0` ↗︎](https://www.npmjs.com/package/@envelop/core/v/5.0.0) (from `^4.0.0`,
    in `dependencies`)
- Updated dependencies
  [[`c859f220b`](https://github.com/Urigo/graphql-mesh/commit/c859f220bc3f7db125511a7b655c8688efe2b14b)]:
  - @graphql-mesh/runtime@0.96.12

## 0.97.13

### Patch Changes

- Updated dependencies
  [[`2eb8d2d56`](https://github.com/Urigo/graphql-mesh/commit/2eb8d2d561ac8aa2f0aff72b8d39bd88963d464c)]:
  - @graphql-mesh/runtime@0.96.11

## 0.97.12

### Patch Changes

- Updated dependencies
  [[`a13969c77`](https://github.com/Urigo/graphql-mesh/commit/a13969c77794c44493d7a9426be7e38a6d673c88)]:
  - @graphql-mesh/types@0.95.7
  - @graphql-mesh/cache-localforage@0.95.7
  - @graphql-mesh/merger-bare@0.95.7
  - @graphql-mesh/merger-stitching@0.95.7
  - @graphql-mesh/runtime@0.96.10
  - @graphql-mesh/store@0.95.7
  - @graphql-mesh/utils@0.95.7

## 0.97.11

### Patch Changes

- Updated dependencies
  [[`482d813a9`](https://github.com/Urigo/graphql-mesh/commit/482d813a9f75935024aa77872125d197f5fca3d0),
  [`482d813a9`](https://github.com/Urigo/graphql-mesh/commit/482d813a9f75935024aa77872125d197f5fca3d0)]:
  - @graphql-mesh/runtime@0.96.9

## 0.97.10

### Patch Changes

- Updated dependencies
  [[`41005ff7d`](https://github.com/Urigo/graphql-mesh/commit/41005ff7d240ef7803c7fcca0504aaf84be850b0)]:
  - @graphql-mesh/runtime@0.96.8

## 0.97.9

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.96.7
  - @graphql-mesh/utils@0.95.6
  - @graphql-mesh/cache-localforage@0.95.6
  - @graphql-mesh/merger-bare@0.95.6
  - @graphql-mesh/merger-stitching@0.95.6
  - @graphql-mesh/store@0.95.6
  - @graphql-mesh/types@0.95.6

## 0.97.8

### Patch Changes

- Updated dependencies
  [[`675cc678a`](https://github.com/Urigo/graphql-mesh/commit/675cc678abb4922a7cad1aafd381dabd73721ffe),
  [`675cc678a`](https://github.com/Urigo/graphql-mesh/commit/675cc678abb4922a7cad1aafd381dabd73721ffe),
  [`b8f16a42b`](https://github.com/Urigo/graphql-mesh/commit/b8f16a42bf599723c2e311c47e74f812c6d1b781),
  [`b8f16a42b`](https://github.com/Urigo/graphql-mesh/commit/b8f16a42bf599723c2e311c47e74f812c6d1b781)]:
  - @graphql-mesh/runtime@0.96.6
  - @graphql-mesh/cross-helpers@0.4.1
  - @graphql-mesh/types@0.95.5
  - @graphql-mesh/store@0.95.5
  - @graphql-mesh/utils@0.95.5
  - @graphql-mesh/cache-localforage@0.95.5
  - @graphql-mesh/merger-bare@0.95.5
  - @graphql-mesh/merger-stitching@0.95.5

## 0.97.7

### Patch Changes

- Updated dependencies
  [[`9c49c5f7f`](https://github.com/Urigo/graphql-mesh/commit/9c49c5f7f7aac44f2fe141ad3d895d2e97205b4b),
  [`9c49c5f7f`](https://github.com/Urigo/graphql-mesh/commit/9c49c5f7f7aac44f2fe141ad3d895d2e97205b4b),
  [`625e5d787`](https://github.com/Urigo/graphql-mesh/commit/625e5d7878d44abd7c9d1542bf5cdcd4e37e2411)]:
  - @graphql-mesh/runtime@0.96.5
  - @graphql-mesh/types@0.95.4
  - @graphql-mesh/cache-localforage@0.95.4
  - @graphql-mesh/merger-bare@0.95.4
  - @graphql-mesh/merger-stitching@0.95.4
  - @graphql-mesh/store@0.95.4
  - @graphql-mesh/utils@0.95.4

## 0.97.6

### Patch Changes

- Updated dependencies
  [[`33ae7a89a`](https://github.com/Urigo/graphql-mesh/commit/33ae7a89a13f40ebbe0a01620e378fe4a914df7f)]:
  - @graphql-mesh/types@0.95.3
  - @graphql-mesh/utils@0.95.3
  - @graphql-mesh/cache-localforage@0.95.3
  - @graphql-mesh/merger-bare@0.95.3
  - @graphql-mesh/merger-stitching@0.95.3
  - @graphql-mesh/runtime@0.96.4
  - @graphql-mesh/store@0.95.3

## 0.97.5

### Patch Changes

- Updated dependencies
  [[`a5ace966e`](https://github.com/Urigo/graphql-mesh/commit/a5ace966e18fac0ed71fb999078fb86499374ced)]:
  - @graphql-mesh/runtime@0.96.3

## 0.97.4

### Patch Changes

- [`bd011678c`](https://github.com/Urigo/graphql-mesh/commit/bd011678c3811c0812156b3fe95ceada054657a9)
  Thanks [@ardatan](https://github.com/ardatan)! - Handle customFetch paths correctly

## 0.97.3

### Patch Changes

- [#5841](https://github.com/Urigo/graphql-mesh/pull/5841)
  [`afa35c853`](https://github.com/Urigo/graphql-mesh/commit/afa35c853b211a16084a435c5678225bd83765bf)
  Thanks [@cweckesser](https://github.com/cweckesser)! - Fix path to file containing custom fetch
  function when building Mesh project

## 0.97.2

### Patch Changes

- Updated dependencies
  [[`d8da4b282`](https://github.com/Urigo/graphql-mesh/commit/d8da4b282ab15ab6d0ea24c78c172e31fa1170ea)]:
  - @graphql-mesh/runtime@0.96.2
  - @graphql-mesh/types@0.95.2
  - @graphql-mesh/cache-localforage@0.95.2
  - @graphql-mesh/merger-bare@0.95.2
  - @graphql-mesh/merger-stitching@0.95.2
  - @graphql-mesh/store@0.95.2
  - @graphql-mesh/utils@0.95.2

## 0.97.1

### Patch Changes

- Updated dependencies
  [[`7cdc69e04`](https://github.com/Urigo/graphql-mesh/commit/7cdc69e0454ab99ea5c3b8072ac28da8f81a8796),
  [`7cdc69e04`](https://github.com/Urigo/graphql-mesh/commit/7cdc69e0454ab99ea5c3b8072ac28da8f81a8796),
  [`7cdc69e04`](https://github.com/Urigo/graphql-mesh/commit/7cdc69e0454ab99ea5c3b8072ac28da8f81a8796),
  [`7cdc69e04`](https://github.com/Urigo/graphql-mesh/commit/7cdc69e0454ab99ea5c3b8072ac28da8f81a8796)]:
  - @graphql-mesh/merger-stitching@0.95.1
  - @graphql-mesh/runtime@0.96.1
  - @graphql-mesh/types@0.95.1
  - @graphql-mesh/merger-bare@0.95.1
  - @graphql-mesh/cache-localforage@0.95.1
  - @graphql-mesh/store@0.95.1
  - @graphql-mesh/utils@0.95.1

## 0.97.0

### Patch Changes

- Updated dependencies
  [[`bb50c4f94`](https://github.com/Urigo/graphql-mesh/commit/bb50c4f941caa59d69186d1415dce5773596e8bc)]:
  - @graphql-mesh/types@0.95.0
  - @graphql-mesh/cache-localforage@0.95.0
  - @graphql-mesh/merger-bare@0.95.0
  - @graphql-mesh/merger-stitching@0.95.0
  - @graphql-mesh/runtime@0.96.0
  - @graphql-mesh/store@0.95.0
  - @graphql-mesh/utils@0.95.0

## 0.96.5

### Patch Changes

- Updated dependencies
  [[`d1310cdff`](https://github.com/Urigo/graphql-mesh/commit/d1310cdff53c53d5342e28b7c0c1af1dd25c6c75)]:
  - @graphql-mesh/utils@0.94.6
  - @graphql-mesh/cache-localforage@0.94.6
  - @graphql-mesh/merger-bare@0.94.6
  - @graphql-mesh/merger-stitching@0.94.6
  - @graphql-mesh/runtime@0.95.4
  - @graphql-mesh/store@0.94.6
  - @graphql-mesh/types@0.94.6

## 0.96.4

### Patch Changes

- [`e9df70280`](https://github.com/Urigo/graphql-mesh/commit/e9df70280dde671be0cd7e4f443c3aab060227fc)
  Thanks [@ardatan](https://github.com/ardatan)! - Use quotes for persisted operation keys

## 0.96.3

### Patch Changes

- Updated dependencies
  [[`f11e9b307`](https://github.com/Urigo/graphql-mesh/commit/f11e9b307f1336d5ead9a75befdb61de963c6c5b)]:
  - @graphql-mesh/utils@0.94.5
  - @graphql-mesh/cache-localforage@0.94.5
  - @graphql-mesh/merger-bare@0.94.5
  - @graphql-mesh/merger-stitching@0.94.5
  - @graphql-mesh/runtime@0.95.3
  - @graphql-mesh/store@0.94.5
  - @graphql-mesh/types@0.94.5

## 0.96.2

### Patch Changes

- Updated dependencies
  [[`52673c705`](https://github.com/Urigo/graphql-mesh/commit/52673c7054a677908902e9249bc7e701923ff1b3),
  [`ff1678eea`](https://github.com/Urigo/graphql-mesh/commit/ff1678eeabec67edaa4991b938ef81437cd9361e)]:
  - @graphql-mesh/store@0.94.4
  - @graphql-mesh/types@0.94.4
  - @graphql-mesh/merger-stitching@0.94.4
  - @graphql-mesh/cache-localforage@0.94.4
  - @graphql-mesh/merger-bare@0.94.4
  - @graphql-mesh/runtime@0.95.2
  - @graphql-mesh/utils@0.94.4

## 0.96.1

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.95.1
  - @graphql-mesh/utils@0.94.3
  - @graphql-mesh/cache-localforage@0.94.3
  - @graphql-mesh/merger-bare@0.94.3
  - @graphql-mesh/merger-stitching@0.94.3
  - @graphql-mesh/store@0.94.3
  - @graphql-mesh/types@0.94.3

## 0.96.0

### Patch Changes

- Updated dependencies
  [[`191f1cc88`](https://github.com/Urigo/graphql-mesh/commit/191f1cc88cdfa6f0ca5b735fbe8677bc2679c9e7)]:
  - @graphql-mesh/runtime@0.95.0

## 0.95.0

### Minor Changes

- [#5632](https://github.com/Urigo/graphql-mesh/pull/5632)
  [`989b55571`](https://github.com/Urigo/graphql-mesh/commit/989b55571aeb3f788926e96e1276fa91b7a649b6)
  Thanks [@ardatan](https://github.com/ardatan)! - Persisted Operations

### Patch Changes

- [#5632](https://github.com/Urigo/graphql-mesh/pull/5632)
  [`989b55571`](https://github.com/Urigo/graphql-mesh/commit/989b55571aeb3f788926e96e1276fa91b7a649b6)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Added dependency
    [`@graphql-yoga/plugin-persisted-operations@^2.0.3` ↗︎](https://www.npmjs.com/package/@graphql-yoga/plugin-persisted-operations/v/2.0.3)
    (to `dependencies`)
- Updated dependencies
  [[`d0d4917f4`](https://github.com/Urigo/graphql-mesh/commit/d0d4917f405d7d6acfba62abef38909e1398ce7c)]:
  - @graphql-mesh/types@0.94.2
  - @graphql-mesh/cache-localforage@0.94.2
  - @graphql-mesh/merger-bare@0.94.2
  - @graphql-mesh/merger-stitching@0.94.2
  - @graphql-mesh/runtime@0.94.2
  - @graphql-mesh/store@0.94.2
  - @graphql-mesh/utils@0.94.2

## 0.94.1

### Patch Changes

- Updated dependencies
  [[`b85a5b1d3`](https://github.com/Urigo/graphql-mesh/commit/b85a5b1d37f4d1c778c6a3527fe60e39fb8b3e94)]:
  - @graphql-mesh/store@0.94.1
  - @graphql-mesh/merger-stitching@0.94.1
  - @graphql-mesh/types@0.94.1
  - @graphql-mesh/merger-bare@0.94.1
  - @graphql-mesh/cache-localforage@0.94.1
  - @graphql-mesh/runtime@0.94.1
  - @graphql-mesh/utils@0.94.1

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
    [`@envelop/core@^4.0.0` ↗︎](https://www.npmjs.com/package/@envelop/core/v/4.0.0) (from `^3.0.6`,
    in `dependencies`)

- [#5446](https://github.com/Urigo/graphql-mesh/pull/5446)
  [`e881ea609`](https://github.com/Urigo/graphql-mesh/commit/e881ea609a1d355356c1dc04c7a42b00b6e86e0d)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/code-file-loader@^8.0.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/8.0.0)
    (from `^7.3.22`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@^8.0.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/8.0.0)
    (from `^7.5.17`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@^8.0.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/8.0.0)
    (from `^7.8.14`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@^9.2.1 || ^10.0.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/9.2.1)
    (from `^9.2.1`, in `peerDependencies`)

- [#5450](https://github.com/Urigo/graphql-mesh/pull/5450)
  [`bc438f835`](https://github.com/Urigo/graphql-mesh/commit/bc438f83549599a544d956ccbb931cf44fb834f4)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@whatwg-node/fetch@^0.9.0` ↗︎](https://www.npmjs.com/package/@whatwg-node/fetch/v/0.9.0) (from
    `^0.8.3`, in `dependencies`)

- [#5456](https://github.com/Urigo/graphql-mesh/pull/5456)
  [`b52b4c7c1`](https://github.com/Urigo/graphql-mesh/commit/b52b4c7c1133a9904080c344dcb5140c1af67f2a)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@envelop/core@^4.0.0` ↗︎](https://www.npmjs.com/package/@envelop/core/v/4.0.0) (from `^3.0.6`,
    in `dependencies`)
- Updated dependencies
  [[`e881ea609`](https://github.com/Urigo/graphql-mesh/commit/e881ea609a1d355356c1dc04c7a42b00b6e86e0d),
  [`e881ea609`](https://github.com/Urigo/graphql-mesh/commit/e881ea609a1d355356c1dc04c7a42b00b6e86e0d),
  [`7fcc4e566`](https://github.com/Urigo/graphql-mesh/commit/7fcc4e566a4fbba5dd6ecb248ddfb95e4c270417),
  [`e881ea609`](https://github.com/Urigo/graphql-mesh/commit/e881ea609a1d355356c1dc04c7a42b00b6e86e0d),
  [`7fcc4e566`](https://github.com/Urigo/graphql-mesh/commit/7fcc4e566a4fbba5dd6ecb248ddfb95e4c270417),
  [`e881ea609`](https://github.com/Urigo/graphql-mesh/commit/e881ea609a1d355356c1dc04c7a42b00b6e86e0d),
  [`bc438f835`](https://github.com/Urigo/graphql-mesh/commit/bc438f83549599a544d956ccbb931cf44fb834f4),
  [`b52b4c7c1`](https://github.com/Urigo/graphql-mesh/commit/b52b4c7c1133a9904080c344dcb5140c1af67f2a),
  [`e881ea609`](https://github.com/Urigo/graphql-mesh/commit/e881ea609a1d355356c1dc04c7a42b00b6e86e0d),
  [`e881ea609`](https://github.com/Urigo/graphql-mesh/commit/e881ea609a1d355356c1dc04c7a42b00b6e86e0d),
  [`4296a55f4`](https://github.com/Urigo/graphql-mesh/commit/4296a55f4a6fb1c8e1701403cfe88067255ae9b7),
  [`e881ea609`](https://github.com/Urigo/graphql-mesh/commit/e881ea609a1d355356c1dc04c7a42b00b6e86e0d),
  [`01fb0cc85`](https://github.com/Urigo/graphql-mesh/commit/01fb0cc858dfbf2cd931d1b08b0749a0b82b232c),
  [`ef520d91e`](https://github.com/Urigo/graphql-mesh/commit/ef520d91e6d1800ed63ef016ed74084261788371)]:
  - @graphql-mesh/cross-helpers@0.4.0
  - @graphql-mesh/merger-bare@0.94.0
  - @graphql-mesh/merger-stitching@0.94.0
  - @graphql-mesh/runtime@0.94.0
  - @graphql-mesh/store@0.94.0
  - @graphql-mesh/types@0.94.0
  - @graphql-mesh/utils@0.94.0
  - @graphql-mesh/cache-localforage@0.94.0

## 0.93.1

### Patch Changes

- [#5365](https://github.com/Urigo/graphql-mesh/pull/5365)
  [`1dd9a6940`](https://github.com/Urigo/graphql-mesh/commit/1dd9a694092094c7f00c6ca53686becadee62cb8)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-mesh/cache-localforage@^0.93.0` ↗︎](https://www.npmjs.com/package/@graphql-mesh/cache-localforage/v/0.93.0)
    (from `^1.0.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/merger-bare@^0.93.0` ↗︎](https://www.npmjs.com/package/@graphql-mesh/merger-bare/v/0.93.0)
    (from `^1.0.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/merger-stitching@^0.93.0` ↗︎](https://www.npmjs.com/package/@graphql-mesh/merger-stitching/v/0.93.0)
    (from `^1.0.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/runtime@^0.93.0` ↗︎](https://www.npmjs.com/package/@graphql-mesh/runtime/v/0.93.0)
    (from `^1.0.0`, in `peerDependencies`)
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
  [`1dd9a6940`](https://github.com/Urigo/graphql-mesh/commit/1dd9a694092094c7f00c6ca53686becadee62cb8),
  [`1dd9a6940`](https://github.com/Urigo/graphql-mesh/commit/1dd9a694092094c7f00c6ca53686becadee62cb8),
  [`1dd9a6940`](https://github.com/Urigo/graphql-mesh/commit/1dd9a694092094c7f00c6ca53686becadee62cb8)]:
  - @graphql-mesh/cache-localforage@0.93.1
  - @graphql-mesh/merger-bare@0.93.1
  - @graphql-mesh/merger-stitching@0.93.1
  - @graphql-mesh/runtime@0.93.1
  - @graphql-mesh/store@0.93.1
  - @graphql-mesh/types@0.93.1
  - @graphql-mesh/utils@0.93.1

## 11.0.0

### Patch Changes

- [#5356](https://github.com/Urigo/graphql-mesh/pull/5356)
  [`72fe781c1`](https://github.com/Urigo/graphql-mesh/commit/72fe781c15f20ad2af792b8245aedfdcc742e048)
  Thanks [@ardatan](https://github.com/ardatan)! - Rearrange dependencies

- Updated dependencies
  [[`0da46e1e6`](https://github.com/Urigo/graphql-mesh/commit/0da46e1e6de9d9f49e1a4444784689a992f4e678),
  [`cff645677`](https://github.com/Urigo/graphql-mesh/commit/cff645677c680e248ed718e5bb98ece5a41f9c0f),
  [`cff645677`](https://github.com/Urigo/graphql-mesh/commit/cff645677c680e248ed718e5bb98ece5a41f9c0f),
  [`cff645677`](https://github.com/Urigo/graphql-mesh/commit/cff645677c680e248ed718e5bb98ece5a41f9c0f),
  [`cff645677`](https://github.com/Urigo/graphql-mesh/commit/cff645677c680e248ed718e5bb98ece5a41f9c0f),
  [`72fe781c1`](https://github.com/Urigo/graphql-mesh/commit/72fe781c15f20ad2af792b8245aedfdcc742e048),
  [`a597261db`](https://github.com/Urigo/graphql-mesh/commit/a597261dbb4f18c47bf7323695e853950ae500df)]:
  - @graphql-mesh/merger-bare@1.0.0
  - @graphql-mesh/merger-stitching@1.0.0
  - @graphql-mesh/runtime@1.0.0
  - @graphql-mesh/types@1.0.0
  - @graphql-mesh/utils@1.0.0
  - @graphql-mesh/cache-localforage@1.0.0
  - @graphql-mesh/store@1.0.0

## 10.1.16

### Patch Changes

- [#5328](https://github.com/Urigo/graphql-mesh/pull/5328)
  [`0d73b3f71`](https://github.com/Urigo/graphql-mesh/commit/0d73b3f71e847d751eea130df62d795c3b06a192)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/code-file-loader@7.3.22` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.22)
    (from `7.3.21`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@7.5.17` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/7.5.17)
    (from `7.5.16`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@7.8.14` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.8.14)
    (from `7.8.13`, in `dependencies`)
- Updated dependencies
  [[`0d73b3f71`](https://github.com/Urigo/graphql-mesh/commit/0d73b3f71e847d751eea130df62d795c3b06a192),
  [`0d73b3f71`](https://github.com/Urigo/graphql-mesh/commit/0d73b3f71e847d751eea130df62d795c3b06a192),
  [`0d73b3f71`](https://github.com/Urigo/graphql-mesh/commit/0d73b3f71e847d751eea130df62d795c3b06a192),
  [`0d73b3f71`](https://github.com/Urigo/graphql-mesh/commit/0d73b3f71e847d751eea130df62d795c3b06a192),
  [`0d73b3f71`](https://github.com/Urigo/graphql-mesh/commit/0d73b3f71e847d751eea130df62d795c3b06a192),
  [`ed2232e71`](https://github.com/Urigo/graphql-mesh/commit/ed2232e715c1dadc3817d8b3b469f75ddbae6ac6)]:
  - @graphql-mesh/merger-bare@0.16.25
  - @graphql-mesh/merger-stitching@0.18.25
  - @graphql-mesh/runtime@0.46.24
  - @graphql-mesh/types@0.91.15
  - @graphql-mesh/utils@0.43.23

## 10.1.15

### Patch Changes

- [`5da7fbcb1`](https://github.com/Urigo/graphql-mesh/commit/5da7fbcb1eb5968b085573aedabdfa196f569f39)
  Thanks [@ardatan](https://github.com/ardatan)! - Handle import expressions correctly for plugin

- Updated dependencies
  [[`20de686dc`](https://github.com/Urigo/graphql-mesh/commit/20de686dcd414112c841cd2c11b1567b82bee134),
  [`3926ac41a`](https://github.com/Urigo/graphql-mesh/commit/3926ac41ac3405ea352b5a945d33770c5bf5d3c2),
  [`20de686dc`](https://github.com/Urigo/graphql-mesh/commit/20de686dcd414112c841cd2c11b1567b82bee134),
  [`3926ac41a`](https://github.com/Urigo/graphql-mesh/commit/3926ac41ac3405ea352b5a945d33770c5bf5d3c2),
  [`20de686dc`](https://github.com/Urigo/graphql-mesh/commit/20de686dcd414112c841cd2c11b1567b82bee134),
  [`3926ac41a`](https://github.com/Urigo/graphql-mesh/commit/3926ac41ac3405ea352b5a945d33770c5bf5d3c2),
  [`20de686dc`](https://github.com/Urigo/graphql-mesh/commit/20de686dcd414112c841cd2c11b1567b82bee134),
  [`3926ac41a`](https://github.com/Urigo/graphql-mesh/commit/3926ac41ac3405ea352b5a945d33770c5bf5d3c2)]:
  - @graphql-mesh/merger-stitching@0.18.24
  - @graphql-mesh/runtime@0.46.23
  - @graphql-mesh/types@0.91.14
  - @graphql-mesh/utils@0.43.22
  - @graphql-mesh/merger-bare@0.16.24

## 10.1.14

### Patch Changes

- Updated dependencies
  [[`870de5dae`](https://github.com/Urigo/graphql-mesh/commit/870de5dae08a7e43d9aa0f52d5d504cffb4d8fc8),
  [`870de5dae`](https://github.com/Urigo/graphql-mesh/commit/870de5dae08a7e43d9aa0f52d5d504cffb4d8fc8),
  [`870de5dae`](https://github.com/Urigo/graphql-mesh/commit/870de5dae08a7e43d9aa0f52d5d504cffb4d8fc8),
  [`aea134764`](https://github.com/Urigo/graphql-mesh/commit/aea1347645c322437ed6ccfadabcfc23065bc9c8),
  [`a1e08193b`](https://github.com/Urigo/graphql-mesh/commit/a1e08193be3ac8cab5f6f8c84025f934134369b6),
  [`6aa7da6f8`](https://github.com/Urigo/graphql-mesh/commit/6aa7da6f8492adb1af5598e501d089b7b008637a)]:
  - @graphql-mesh/merger-stitching@0.18.23
  - @graphql-mesh/runtime@0.46.22
  - @graphql-mesh/types@0.91.13
  - @graphql-mesh/utils@0.43.21
  - @graphql-mesh/merger-bare@0.16.23

## 10.1.13

### Patch Changes

- [#5252](https://github.com/Urigo/graphql-mesh/pull/5252)
  [`c90eb5ac6`](https://github.com/Urigo/graphql-mesh/commit/c90eb5ac631507de1f49db68ca681193cc5a20b5)
  Thanks [@ardatan](https://github.com/ardatan)! - Make shared packages peer dependency

- Updated dependencies
  [[`c90eb5ac6`](https://github.com/Urigo/graphql-mesh/commit/c90eb5ac631507de1f49db68ca681193cc5a20b5)]:
  - @graphql-mesh/cache-localforage@0.7.20
  - @graphql-mesh/merger-stitching@0.18.22
  - @graphql-mesh/cross-helpers@0.3.4
  - @graphql-mesh/merger-bare@0.16.22
  - @graphql-mesh/runtime@0.46.21
  - @graphql-mesh/store@0.9.20
  - @graphql-mesh/types@0.91.12
  - @graphql-mesh/utils@0.43.20

## 10.1.12

### Patch Changes

- [#5192](https://github.com/Urigo/graphql-mesh/pull/5192)
  [`7e7096695`](https://github.com/Urigo/graphql-mesh/commit/7e709669564fa427332b8af00bc66234485f3d54)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/load@7.8.13` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.8.13)
    (from `7.8.12`, in `dependencies`)

- [#5249](https://github.com/Urigo/graphql-mesh/pull/5249)
  [`9854f62b1`](https://github.com/Urigo/graphql-mesh/commit/9854f62b16981308247c0aeacd1724498e9e9963)
  Thanks [@ardatan](https://github.com/ardatan)! - Fix module import issues

- Updated dependencies
  [[`7e7096695`](https://github.com/Urigo/graphql-mesh/commit/7e709669564fa427332b8af00bc66234485f3d54),
  [`7e7096695`](https://github.com/Urigo/graphql-mesh/commit/7e709669564fa427332b8af00bc66234485f3d54),
  [`7e7096695`](https://github.com/Urigo/graphql-mesh/commit/7e709669564fa427332b8af00bc66234485f3d54),
  [`7e7096695`](https://github.com/Urigo/graphql-mesh/commit/7e709669564fa427332b8af00bc66234485f3d54)]:
  - @graphql-mesh/merger-bare@0.16.21
  - @graphql-mesh/merger-stitching@0.18.21
  - @graphql-mesh/runtime@0.46.20
  - @graphql-mesh/types@0.91.11
  - @graphql-mesh/cache-localforage@0.7.19
  - @graphql-mesh/store@0.9.19
  - @graphql-mesh/utils@0.43.19

## 10.1.11

### Patch Changes

- [#5239](https://github.com/Urigo/graphql-mesh/pull/5239)
  [`3f658a771`](https://github.com/Urigo/graphql-mesh/commit/3f658a7711cd68bc7451c1494699c5ffb8e919ce)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@whatwg-node/fetch@^0.8.3` ↗︎](https://www.npmjs.com/package/@whatwg-node/fetch/v/0.8.3) (from
    `^0.8.0`, in `dependencies`)
- Updated dependencies
  [[`3f658a771`](https://github.com/Urigo/graphql-mesh/commit/3f658a7711cd68bc7451c1494699c5ffb8e919ce),
  [`3f658a771`](https://github.com/Urigo/graphql-mesh/commit/3f658a7711cd68bc7451c1494699c5ffb8e919ce)]:
  - @graphql-mesh/runtime@0.46.19
  - @graphql-mesh/utils@0.43.18
  - @graphql-mesh/cache-localforage@0.7.18
  - @graphql-mesh/merger-bare@0.16.20
  - @graphql-mesh/merger-stitching@0.18.20
  - @graphql-mesh/store@0.9.18
  - @graphql-mesh/types@0.91.10

## 10.1.10

### Patch Changes

- Updated dependencies
  [[`a272fdbca`](https://github.com/Urigo/graphql-mesh/commit/a272fdbca655b17119fb1dcb1c44498f387b1edc)]:
  - @graphql-mesh/types@0.91.9
  - @graphql-mesh/cache-localforage@0.7.17
  - @graphql-mesh/merger-bare@0.16.19
  - @graphql-mesh/merger-stitching@0.18.19
  - @graphql-mesh/runtime@0.46.18
  - @graphql-mesh/store@0.9.17
  - @graphql-mesh/utils@0.43.17

## 10.1.9

### Patch Changes

- Updated dependencies
  [[`b86d420d4`](https://github.com/Urigo/graphql-mesh/commit/b86d420d4fdf1132f3485c35087aaecbce45a728)]:
  - @graphql-mesh/store@0.9.16
  - @graphql-mesh/merger-stitching@0.18.18
  - @graphql-mesh/types@0.91.8
  - @graphql-mesh/merger-bare@0.16.18
  - @graphql-mesh/cache-localforage@0.7.16
  - @graphql-mesh/runtime@0.46.17
  - @graphql-mesh/utils@0.43.16

## 10.1.8

### Patch Changes

- Updated dependencies
  [[`fa2c010c1`](https://github.com/Urigo/graphql-mesh/commit/fa2c010c13f95ce401c345a1330d8fddabeebc17)]:
  - @graphql-mesh/utils@0.43.15
  - @graphql-mesh/cache-localforage@0.7.15
  - @graphql-mesh/merger-bare@0.16.17
  - @graphql-mesh/merger-stitching@0.18.17
  - @graphql-mesh/runtime@0.46.16
  - @graphql-mesh/store@0.9.15
  - @graphql-mesh/types@0.91.7

## 10.1.7

### Patch Changes

- [#5160](https://github.com/Urigo/graphql-mesh/pull/5160)
  [`7def5adae`](https://github.com/Urigo/graphql-mesh/commit/7def5adae9e1cab3597320731ca6767bde5c04a1)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@envelop/core@3.0.5` ↗︎](https://www.npmjs.com/package/@envelop/core/v/3.0.5) (from `3.0.4`, in
    `dependencies`)

- [#5167](https://github.com/Urigo/graphql-mesh/pull/5167)
  [`ab08c2af5`](https://github.com/Urigo/graphql-mesh/commit/ab08c2af559aee4ee009c1bafceab7f5d1e87321)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@envelop/core@3.0.6` ↗︎](https://www.npmjs.com/package/@envelop/core/v/3.0.6) (from `3.0.5`, in
    `dependencies`)
- Updated dependencies
  [[`0b438c329`](https://github.com/Urigo/graphql-mesh/commit/0b438c32950f524db65163d67f6a64f451214391),
  [`7def5adae`](https://github.com/Urigo/graphql-mesh/commit/7def5adae9e1cab3597320731ca6767bde5c04a1),
  [`ab08c2af5`](https://github.com/Urigo/graphql-mesh/commit/ab08c2af559aee4ee009c1bafceab7f5d1e87321),
  [`0b438c329`](https://github.com/Urigo/graphql-mesh/commit/0b438c32950f524db65163d67f6a64f451214391),
  [`0b438c329`](https://github.com/Urigo/graphql-mesh/commit/0b438c32950f524db65163d67f6a64f451214391),
  [`0b438c329`](https://github.com/Urigo/graphql-mesh/commit/0b438c32950f524db65163d67f6a64f451214391)]:
  - @graphql-mesh/merger-stitching@0.18.16
  - @graphql-mesh/runtime@0.46.15
  - @graphql-mesh/types@0.91.6
  - @graphql-mesh/utils@0.43.14
  - @graphql-mesh/merger-bare@0.16.16
  - @graphql-mesh/cache-localforage@0.7.14
  - @graphql-mesh/store@0.9.14

## 10.1.6

### Patch Changes

- Updated dependencies
  [[`5c19f8d6f`](https://github.com/Urigo/graphql-mesh/commit/5c19f8d6f79f2d9bfbeb6458c8dc7a1729c37db9)]:
  - @graphql-mesh/types@0.91.5
  - @graphql-mesh/cache-localforage@0.7.13
  - @graphql-mesh/merger-bare@0.16.15
  - @graphql-mesh/merger-stitching@0.18.15
  - @graphql-mesh/runtime@0.46.14
  - @graphql-mesh/store@0.9.13
  - @graphql-mesh/utils@0.43.13

## 10.1.5

### Patch Changes

- Updated dependencies
  [[`63ab17f0b`](https://github.com/Urigo/graphql-mesh/commit/63ab17f0bd402b5a3923d752ba715f556f3beadd)]:
  - @graphql-mesh/types@0.91.4
  - @graphql-mesh/cache-localforage@0.7.12
  - @graphql-mesh/merger-bare@0.16.14
  - @graphql-mesh/merger-stitching@0.18.14
  - @graphql-mesh/runtime@0.46.13
  - @graphql-mesh/store@0.9.12
  - @graphql-mesh/utils@0.43.12

## 10.1.4

### Patch Changes

- [#5135](https://github.com/Urigo/graphql-mesh/pull/5135)
  [`8c9c39cf5`](https://github.com/Urigo/graphql-mesh/commit/8c9c39cf56c0cd0e3e3908b5c54cb4c1bca4151e)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/code-file-loader@7.3.21` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.21)
    (from `7.3.20`, in `dependencies`)
- Updated dependencies
  [[`8c9c39cf5`](https://github.com/Urigo/graphql-mesh/commit/8c9c39cf56c0cd0e3e3908b5c54cb4c1bca4151e),
  [`8c9c39cf5`](https://github.com/Urigo/graphql-mesh/commit/8c9c39cf56c0cd0e3e3908b5c54cb4c1bca4151e),
  [`8c9c39cf5`](https://github.com/Urigo/graphql-mesh/commit/8c9c39cf56c0cd0e3e3908b5c54cb4c1bca4151e),
  [`8c9c39cf5`](https://github.com/Urigo/graphql-mesh/commit/8c9c39cf56c0cd0e3e3908b5c54cb4c1bca4151e)]:
  - @graphql-mesh/merger-stitching@0.18.13
  - @graphql-mesh/runtime@0.46.11
  - @graphql-mesh/types@0.91.3
  - @graphql-mesh/utils@0.43.11
  - @graphql-mesh/merger-bare@0.16.13
  - @graphql-mesh/cache-localforage@0.7.11
  - @graphql-mesh/store@0.9.11

## 10.1.3

### Patch Changes

- Updated dependencies
  [[`975715275`](https://github.com/Urigo/graphql-mesh/commit/9757152751e37062bca4ba114bee65a0c79a3d4d),
  [`989a47802`](https://github.com/Urigo/graphql-mesh/commit/989a478027b703ab969d529f09bc83071fe4f96f),
  [`3f4ca5b6b`](https://github.com/Urigo/graphql-mesh/commit/3f4ca5b6b39b1946fa7bd10f0de2a69b8b414376)]:
  - @graphql-mesh/cross-helpers@0.3.3
  - @graphql-mesh/types@0.91.2
  - @graphql-mesh/runtime@0.46.10
  - @graphql-mesh/store@0.9.10
  - @graphql-mesh/utils@0.43.10
  - @graphql-mesh/cache-localforage@0.7.10
  - @graphql-mesh/merger-bare@0.16.12
  - @graphql-mesh/merger-stitching@0.18.12

## 10.1.2

### Patch Changes

- Updated dependencies
  [[`d694ccc1f`](https://github.com/Urigo/graphql-mesh/commit/d694ccc1f5a2cbc3ed97778a3210594005f2830b)]:
  - @graphql-mesh/utils@0.43.9
  - @graphql-mesh/cache-localforage@0.7.9
  - @graphql-mesh/merger-bare@0.16.11
  - @graphql-mesh/merger-stitching@0.18.11
  - @graphql-mesh/runtime@0.46.9
  - @graphql-mesh/store@0.9.9
  - @graphql-mesh/types@0.91.1

## 10.1.1

### Patch Changes

- [#5091](https://github.com/Urigo/graphql-mesh/pull/5091)
  [`89bb72165`](https://github.com/Urigo/graphql-mesh/commit/89bb7216580a05740a377962ae988a3674b6282e)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/code-file-loader@7.3.20` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.20)
    (from `7.3.16`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@7.5.16` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/7.5.16)
    (from `7.5.14`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@7.8.12` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.8.12)
    (from `7.8.10`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@9.2.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/9.2.1)
    (from `9.1.4`, in `dependencies`)
  - Updated dependency
    [`@whatwg-node/fetch@^0.8.0` ↗︎](https://www.npmjs.com/package/@whatwg-node/fetch/v/0.8.0) (from
    `^0.6.0`, in `dependencies`)
- Updated dependencies
  [[`89bb72165`](https://github.com/Urigo/graphql-mesh/commit/89bb7216580a05740a377962ae988a3674b6282e),
  [`89bb72165`](https://github.com/Urigo/graphql-mesh/commit/89bb7216580a05740a377962ae988a3674b6282e),
  [`89bb72165`](https://github.com/Urigo/graphql-mesh/commit/89bb7216580a05740a377962ae988a3674b6282e),
  [`89bb72165`](https://github.com/Urigo/graphql-mesh/commit/89bb7216580a05740a377962ae988a3674b6282e),
  [`89bb72165`](https://github.com/Urigo/graphql-mesh/commit/89bb7216580a05740a377962ae988a3674b6282e),
  [`89bb72165`](https://github.com/Urigo/graphql-mesh/commit/89bb7216580a05740a377962ae988a3674b6282e),
  [`89bb72165`](https://github.com/Urigo/graphql-mesh/commit/89bb7216580a05740a377962ae988a3674b6282e),
  [`7e8bb87dd`](https://github.com/Urigo/graphql-mesh/commit/7e8bb87ddf4cb1210db6873334bdd18007cc0552)]:
  - @graphql-mesh/cross-helpers@0.3.2
  - @graphql-mesh/merger-bare@0.16.10
  - @graphql-mesh/merger-stitching@0.18.10
  - @graphql-mesh/runtime@0.46.8
  - @graphql-mesh/store@0.9.8
  - @graphql-mesh/types@0.91.0
  - @graphql-mesh/utils@0.43.8
  - @graphql-mesh/cache-localforage@0.7.8

## 10.1.0

### Minor Changes

- [#5078](https://github.com/Urigo/graphql-mesh/pull/5078)
  [`74124248e`](https://github.com/Urigo/graphql-mesh/commit/74124248ea73e8e75abdd9f02d471eb45e481013)
  Thanks [@ardatan](https://github.com/ardatan)! - Support GraphQL Armor plugins

### Patch Changes

- Updated dependencies
  [[`2005d2b28`](https://github.com/Urigo/graphql-mesh/commit/2005d2b2864b13ae163e86b9ea6627f2a4b2ff72),
  [`2005d2b28`](https://github.com/Urigo/graphql-mesh/commit/2005d2b2864b13ae163e86b9ea6627f2a4b2ff72),
  [`2005d2b28`](https://github.com/Urigo/graphql-mesh/commit/2005d2b2864b13ae163e86b9ea6627f2a4b2ff72),
  [`2005d2b28`](https://github.com/Urigo/graphql-mesh/commit/2005d2b2864b13ae163e86b9ea6627f2a4b2ff72),
  [`bcf29dfd0`](https://github.com/Urigo/graphql-mesh/commit/bcf29dfd02d19cf5c770b83fc627f059569a0fac)]:
  - @graphql-mesh/merger-stitching@0.18.9
  - @graphql-mesh/runtime@0.46.7
  - @graphql-mesh/types@0.90.0
  - @graphql-mesh/utils@0.43.7
  - @graphql-mesh/merger-bare@0.16.9
  - @graphql-mesh/cache-localforage@0.7.7
  - @graphql-mesh/store@0.9.7

## 10.0.7

### Patch Changes

- [#5073](https://github.com/Urigo/graphql-mesh/pull/5073)
  [`ed5843d8a`](https://github.com/Urigo/graphql-mesh/commit/ed5843d8a771045eed61cdad33b72734666577d5)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/load@7.8.10` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.8.10)
    (from `7.8.9`, in `dependencies`)
- Updated dependencies
  [[`ed5843d8a`](https://github.com/Urigo/graphql-mesh/commit/ed5843d8a771045eed61cdad33b72734666577d5),
  [`ed5843d8a`](https://github.com/Urigo/graphql-mesh/commit/ed5843d8a771045eed61cdad33b72734666577d5),
  [`ed5843d8a`](https://github.com/Urigo/graphql-mesh/commit/ed5843d8a771045eed61cdad33b72734666577d5),
  [`ed5843d8a`](https://github.com/Urigo/graphql-mesh/commit/ed5843d8a771045eed61cdad33b72734666577d5),
  [`ed5843d8a`](https://github.com/Urigo/graphql-mesh/commit/ed5843d8a771045eed61cdad33b72734666577d5)]:
  - @graphql-mesh/merger-bare@0.16.8
  - @graphql-mesh/merger-stitching@0.18.8
  - @graphql-mesh/runtime@0.46.6
  - @graphql-mesh/types@0.89.5
  - @graphql-mesh/utils@0.43.6
  - @graphql-mesh/cache-localforage@0.7.6
  - @graphql-mesh/store@0.9.6

## 10.0.6

### Patch Changes

- [#4988](https://github.com/Urigo/graphql-mesh/pull/4988)
  [`ad938f485`](https://github.com/Urigo/graphql-mesh/commit/ad938f485a9b881a0379284ac582c6c599aa1117)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@whatwg-node/fetch@^0.6.0` ↗︎](https://www.npmjs.com/package/@whatwg-node/fetch/v/0.6.0) (from
    `^0.5.0`, in `dependencies`)

- [#5028](https://github.com/Urigo/graphql-mesh/pull/5028)
  [`994813331`](https://github.com/Urigo/graphql-mesh/commit/99481333186e8471207e21ad14c7883f7215ce1c)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/code-file-loader@7.3.16` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.16)
    (from `7.3.15`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@7.5.14` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/7.5.14)
    (from `7.5.13`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@7.8.9` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.8.9) (from
    `7.8.8`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@9.1.4` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/9.1.4)
    (from `9.1.3`, in `dependencies`)

- [#4930](https://github.com/Urigo/graphql-mesh/pull/4930)
  [`c015b02a1`](https://github.com/Urigo/graphql-mesh/commit/c015b02a1aa50e4d760c3fd59f76dc5dfe587664)
  Thanks [@gilgardosh](https://github.com/gilgardosh)! - Prettier fixes

- Updated dependencies
  [[`994813331`](https://github.com/Urigo/graphql-mesh/commit/99481333186e8471207e21ad14c7883f7215ce1c),
  [`994813331`](https://github.com/Urigo/graphql-mesh/commit/99481333186e8471207e21ad14c7883f7215ce1c),
  [`994813331`](https://github.com/Urigo/graphql-mesh/commit/99481333186e8471207e21ad14c7883f7215ce1c),
  [`ad938f485`](https://github.com/Urigo/graphql-mesh/commit/ad938f485a9b881a0379284ac582c6c599aa1117),
  [`994813331`](https://github.com/Urigo/graphql-mesh/commit/99481333186e8471207e21ad14c7883f7215ce1c),
  [`994813331`](https://github.com/Urigo/graphql-mesh/commit/99481333186e8471207e21ad14c7883f7215ce1c),
  [`994813331`](https://github.com/Urigo/graphql-mesh/commit/99481333186e8471207e21ad14c7883f7215ce1c),
  [`994813331`](https://github.com/Urigo/graphql-mesh/commit/99481333186e8471207e21ad14c7883f7215ce1c),
  [`c015b02a1`](https://github.com/Urigo/graphql-mesh/commit/c015b02a1aa50e4d760c3fd59f76dc5dfe587664),
  [`4f0b102dd`](https://github.com/Urigo/graphql-mesh/commit/4f0b102ddb093a14c8dec613c3b59db88ba1069e),
  [`d573d203f`](https://github.com/Urigo/graphql-mesh/commit/d573d203f8bb04ff75cb4d83ba0deaa2bf9818a7)]:
  - @graphql-mesh/cross-helpers@0.3.1
  - @graphql-mesh/merger-bare@0.16.7
  - @graphql-mesh/merger-stitching@0.18.7
  - @graphql-mesh/runtime@0.46.5
  - @graphql-mesh/store@0.9.5
  - @graphql-mesh/types@0.89.4
  - @graphql-mesh/utils@0.43.5
  - @graphql-mesh/cache-localforage@0.7.5

## 10.0.5

### Patch Changes

- Updated dependencies
  [[`99f4c84e6`](https://github.com/Urigo/graphql-mesh/commit/99f4c84e619996bc4f392bc81c33022b8678e0d9),
  [`99f4c84e6`](https://github.com/Urigo/graphql-mesh/commit/99f4c84e619996bc4f392bc81c33022b8678e0d9),
  [`99f4c84e6`](https://github.com/Urigo/graphql-mesh/commit/99f4c84e619996bc4f392bc81c33022b8678e0d9),
  [`99f4c84e6`](https://github.com/Urigo/graphql-mesh/commit/99f4c84e619996bc4f392bc81c33022b8678e0d9)]:
  - @graphql-mesh/merger-stitching@0.18.6
  - @graphql-mesh/runtime@0.46.4
  - @graphql-mesh/types@0.89.3
  - @graphql-mesh/utils@0.43.4
  - @graphql-mesh/merger-bare@0.16.6
  - @graphql-mesh/cache-localforage@0.7.4
  - @graphql-mesh/store@0.9.4

## 10.0.4

### Patch Changes

- Updated dependencies
  [[`0a4a77135`](https://github.com/Urigo/graphql-mesh/commit/0a4a771353c2fa1700afaeb54561c078df5229ec)]:
  - @graphql-mesh/merger-stitching@0.18.5
  - @graphql-mesh/runtime@0.46.3
  - @graphql-mesh/merger-bare@0.16.5

## 10.0.3

### Patch Changes

- Updated dependencies
  [[`deb9912e0`](https://github.com/Urigo/graphql-mesh/commit/deb9912e0bc2ae782c9570b60a7224b47af341eb)]:
  - @graphql-mesh/types@0.89.2
  - @graphql-mesh/runtime@0.46.2
  - @graphql-mesh/utils@0.43.3
  - @graphql-mesh/cache-localforage@0.7.3
  - @graphql-mesh/merger-bare@0.16.4
  - @graphql-mesh/merger-stitching@0.18.4
  - @graphql-mesh/store@0.9.3

## 10.0.2

### Patch Changes

- Updated dependencies
  [[`f1c2e20e5`](https://github.com/Urigo/graphql-mesh/commit/f1c2e20e5228425dc220986d85653fc7f3811e43),
  [`f1c2e20e5`](https://github.com/Urigo/graphql-mesh/commit/f1c2e20e5228425dc220986d85653fc7f3811e43),
  [`f1c2e20e5`](https://github.com/Urigo/graphql-mesh/commit/f1c2e20e5228425dc220986d85653fc7f3811e43),
  [`f1c2e20e5`](https://github.com/Urigo/graphql-mesh/commit/f1c2e20e5228425dc220986d85653fc7f3811e43)]:
  - @graphql-mesh/merger-stitching@0.18.3
  - @graphql-mesh/runtime@0.46.1
  - @graphql-mesh/types@0.89.1
  - @graphql-mesh/utils@0.43.2
  - @graphql-mesh/merger-bare@0.16.3
  - @graphql-mesh/cache-localforage@0.7.2
  - @graphql-mesh/store@0.9.2

## 10.0.1

### Patch Changes

- Updated dependencies
  [[`18be4e9f9`](https://github.com/Urigo/graphql-mesh/commit/18be4e9f96974b9f1d7d5c6d183db9aef8dbe077)]:
  - @graphql-mesh/merger-stitching@0.18.2
  - @graphql-mesh/merger-bare@0.16.2

## 10.0.0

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
  - @graphql-mesh/runtime@0.46.0
  - @graphql-mesh/types@0.89.0
  - @graphql-mesh/cache-localforage@0.7.1
  - @graphql-mesh/merger-bare@0.16.1
  - @graphql-mesh/merger-stitching@0.18.1
  - @graphql-mesh/store@0.9.1
  - @graphql-mesh/utils@0.43.1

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
    [`@graphql-tools/code-file-loader@7.3.15` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.15)
    (from `7.3.13`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@7.5.13` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/7.5.13)
    (from `7.5.11`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@7.8.8` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.8.8) (from
    `7.8.6`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@9.1.3` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/9.1.3)
    (from `9.1.1`, in `dependencies`)
- Updated dependencies
  [[`500a4504c`](https://github.com/Urigo/graphql-mesh/commit/500a4504c734ee1eaf55daa2296789096034513f),
  [`500a4504c`](https://github.com/Urigo/graphql-mesh/commit/500a4504c734ee1eaf55daa2296789096034513f),
  [`500a4504c`](https://github.com/Urigo/graphql-mesh/commit/500a4504c734ee1eaf55daa2296789096034513f),
  [`500a4504c`](https://github.com/Urigo/graphql-mesh/commit/500a4504c734ee1eaf55daa2296789096034513f),
  [`500a4504c`](https://github.com/Urigo/graphql-mesh/commit/500a4504c734ee1eaf55daa2296789096034513f),
  [`500a4504c`](https://github.com/Urigo/graphql-mesh/commit/500a4504c734ee1eaf55daa2296789096034513f),
  [`500a4504c`](https://github.com/Urigo/graphql-mesh/commit/500a4504c734ee1eaf55daa2296789096034513f),
  [`1a28c92c2`](https://github.com/Urigo/graphql-mesh/commit/1a28c92c2d67b89b48581b7bb1414d1404428cdb)]:
  - @graphql-mesh/cross-helpers@0.3.0
  - @graphql-mesh/merger-bare@0.16.0
  - @graphql-mesh/merger-stitching@0.18.0
  - @graphql-mesh/runtime@0.45.0
  - @graphql-mesh/store@0.9.0
  - @graphql-mesh/types@0.88.0
  - @graphql-mesh/utils@0.43.0
  - @graphql-mesh/cache-localforage@0.7.0

## 8.0.36

### Patch Changes

- Updated dependencies
  [[`3ced82c45`](https://github.com/Urigo/graphql-mesh/commit/3ced82c45ed50eefe238c569a1eefdac164dff77),
  [`3ced82c45`](https://github.com/Urigo/graphql-mesh/commit/3ced82c45ed50eefe238c569a1eefdac164dff77)]:
  - @graphql-mesh/merger-stitching@0.17.11
  - @graphql-mesh/runtime@0.44.37
  - @graphql-mesh/merger-bare@0.15.51

## 8.0.35

### Patch Changes

- Updated dependencies
  [[`eba73c626`](https://github.com/Urigo/graphql-mesh/commit/eba73c6261a2fdde8ece31915202203b70ff0e5f)]:
  - @graphql-mesh/utils@0.42.9
  - @graphql-mesh/cache-localforage@0.6.63
  - @graphql-mesh/merger-bare@0.15.50
  - @graphql-mesh/merger-stitching@0.17.10
  - @graphql-mesh/runtime@0.44.36
  - @graphql-mesh/store@0.8.65
  - @graphql-mesh/types@0.87.1

## 8.0.34

### Patch Changes

- [#4854](https://github.com/Urigo/graphql-mesh/pull/4854)
  [`0d9771428`](https://github.com/Urigo/graphql-mesh/commit/0d97714284a6eea31c2c9420addd4a1518584924)
  Thanks [@ardatan](https://github.com/ardatan)! - New GraphQL Hive plugin

- Updated dependencies
  [[`0d9771428`](https://github.com/Urigo/graphql-mesh/commit/0d97714284a6eea31c2c9420addd4a1518584924),
  [`686b3301b`](https://github.com/Urigo/graphql-mesh/commit/686b3301b2441bc095a379d95e77686b4f5ceb70)]:
  - @graphql-mesh/types@0.87.0
  - @graphql-mesh/cache-localforage@0.6.62
  - @graphql-mesh/merger-bare@0.15.49
  - @graphql-mesh/merger-stitching@0.17.9
  - @graphql-mesh/runtime@0.44.35
  - @graphql-mesh/store@0.8.64
  - @graphql-mesh/utils@0.42.8

## 8.0.33

### Patch Changes

- [#4850](https://github.com/Urigo/graphql-mesh/pull/4850)
  [`7df7c644d`](https://github.com/Urigo/graphql-mesh/commit/7df7c644d85c00c0c0c3f8907854bbef50d298eb)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/code-file-loader@7.3.13` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.13)
    (from `7.3.12`, in `dependencies`)
  - Updated dependency
    [`@envelop/core@3.0.4` ↗︎](https://www.npmjs.com/package/@envelop/core/v/3.0.4) (from `3.0.3`, in
    `dependencies`)
- Updated dependencies
  [[`68e842636`](https://github.com/Urigo/graphql-mesh/commit/68e84263631d85ad7cfb6e886dcf8da8951174db),
  [`7df7c644d`](https://github.com/Urigo/graphql-mesh/commit/7df7c644d85c00c0c0c3f8907854bbef50d298eb)]:
  - @graphql-mesh/merger-stitching@0.17.8
  - @graphql-mesh/runtime@0.44.34
  - @graphql-mesh/merger-bare@0.15.48

## 8.0.32

### Patch Changes

- [#4790](https://github.com/Urigo/graphql-mesh/pull/4790)
  [`8c7d96cff`](https://github.com/Urigo/graphql-mesh/commit/8c7d96cff868095216520bafebe989ec94a9df65)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@9.1.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/9.1.0)
    (from `9.0.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@7.8.5` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.8.5) (from
    `7.8.4`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/code-file-loader@7.3.11` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.11)
    (from `7.3.10`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@7.5.10` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/7.5.10)
    (from `7.5.9`, in `dependencies`)

- [#4809](https://github.com/Urigo/graphql-mesh/pull/4809)
  [`db95881b5`](https://github.com/Urigo/graphql-mesh/commit/db95881b530053064425f476ccac7d552d44af33)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@9.1.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/9.1.1)
    (from `9.1.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@7.8.6` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.8.6) (from
    `7.8.5`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/code-file-loader@7.3.12` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.12)
    (from `7.3.11`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@7.5.11` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/7.5.11)
    (from `7.5.10`, in `dependencies`)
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
  [`db95881b5`](https://github.com/Urigo/graphql-mesh/commit/db95881b530053064425f476ccac7d552d44af33),
  [`8c7d96cff`](https://github.com/Urigo/graphql-mesh/commit/8c7d96cff868095216520bafebe989ec94a9df65),
  [`990f649ef`](https://github.com/Urigo/graphql-mesh/commit/990f649ef8832bc786b89b0c15744d49a422bb03),
  [`db95881b5`](https://github.com/Urigo/graphql-mesh/commit/db95881b530053064425f476ccac7d552d44af33),
  [`8c7d96cff`](https://github.com/Urigo/graphql-mesh/commit/8c7d96cff868095216520bafebe989ec94a9df65),
  [`990f649ef`](https://github.com/Urigo/graphql-mesh/commit/990f649ef8832bc786b89b0c15744d49a422bb03),
  [`db95881b5`](https://github.com/Urigo/graphql-mesh/commit/db95881b530053064425f476ccac7d552d44af33),
  [`76deb32d1`](https://github.com/Urigo/graphql-mesh/commit/76deb32d1c036bc8da171be55582ec3f7b9c5015),
  [`baa4fbf82`](https://github.com/Urigo/graphql-mesh/commit/baa4fbf82af4a8787b9cab8c99e9177e3491ecf8),
  [`7390ca341`](https://github.com/Urigo/graphql-mesh/commit/7390ca341c9135625f89f1e03a9d15938880154e),
  [`cf9c6d5e0`](https://github.com/Urigo/graphql-mesh/commit/cf9c6d5e00e41f2403bcb9ad1a6e403390ff3ec6)]:
  - @graphql-mesh/cross-helpers@0.2.10
  - @graphql-mesh/merger-bare@0.15.47
  - @graphql-mesh/merger-stitching@0.17.7
  - @graphql-mesh/runtime@0.44.32
  - @graphql-mesh/store@0.8.63
  - @graphql-mesh/types@0.86.0
  - @graphql-mesh/utils@0.42.7
  - @graphql-mesh/cache-localforage@0.6.61

## 8.0.31

### Patch Changes

- [#4773](https://github.com/Urigo/graphql-mesh/pull/4773)
  [`d9c5c1195`](https://github.com/Urigo/graphql-mesh/commit/d9c5c119522a1c4cad455d62818e07a2b8f41005)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/load@7.8.3` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.8.3) (from
    `7.8.2`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/code-file-loader@7.3.9` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.9)
    (from `7.3.8`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@7.5.8` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/7.5.8)
    (from `7.5.7`, in `dependencies`)

- [#4775](https://github.com/Urigo/graphql-mesh/pull/4775)
  [`a764fe0d3`](https://github.com/Urigo/graphql-mesh/commit/a764fe0d36928cd830e79942f8ab57cd70d2602a)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@9.0.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/9.0.1)
    (from `8.13.1`, in `dependencies`)

- [#4779](https://github.com/Urigo/graphql-mesh/pull/4779)
  [`85e5071d0`](https://github.com/Urigo/graphql-mesh/commit/85e5071d084d5372830213511f55f4a30a17bb33)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/load@7.8.4` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.8.4) (from
    `7.8.3`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/code-file-loader@7.3.10` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.10)
    (from `7.3.9`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@7.5.9` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/7.5.9)
    (from `7.5.8`, in `dependencies`)

- [`081b3e957`](https://github.com/Urigo/graphql-mesh/commit/081b3e9579d6e6f56c05d7b3837c03d9896b665b)
  Thanks [@ardatan](https://github.com/ardatan)! - Fix generated code for adding additionalResolvers
  defined in additionalTypeDefs with @resolveTo

- Updated dependencies
  [[`a764fe0d3`](https://github.com/Urigo/graphql-mesh/commit/a764fe0d36928cd830e79942f8ab57cd70d2602a),
  [`d9c5c1195`](https://github.com/Urigo/graphql-mesh/commit/d9c5c119522a1c4cad455d62818e07a2b8f41005),
  [`a764fe0d3`](https://github.com/Urigo/graphql-mesh/commit/a764fe0d36928cd830e79942f8ab57cd70d2602a),
  [`85e5071d0`](https://github.com/Urigo/graphql-mesh/commit/85e5071d084d5372830213511f55f4a30a17bb33),
  [`d9c5c1195`](https://github.com/Urigo/graphql-mesh/commit/d9c5c119522a1c4cad455d62818e07a2b8f41005),
  [`a764fe0d3`](https://github.com/Urigo/graphql-mesh/commit/a764fe0d36928cd830e79942f8ab57cd70d2602a),
  [`85e5071d0`](https://github.com/Urigo/graphql-mesh/commit/85e5071d084d5372830213511f55f4a30a17bb33),
  [`d9c5c1195`](https://github.com/Urigo/graphql-mesh/commit/d9c5c119522a1c4cad455d62818e07a2b8f41005),
  [`a764fe0d3`](https://github.com/Urigo/graphql-mesh/commit/a764fe0d36928cd830e79942f8ab57cd70d2602a),
  [`85e5071d0`](https://github.com/Urigo/graphql-mesh/commit/85e5071d084d5372830213511f55f4a30a17bb33),
  [`a764fe0d3`](https://github.com/Urigo/graphql-mesh/commit/a764fe0d36928cd830e79942f8ab57cd70d2602a),
  [`d9c5c1195`](https://github.com/Urigo/graphql-mesh/commit/d9c5c119522a1c4cad455d62818e07a2b8f41005),
  [`a764fe0d3`](https://github.com/Urigo/graphql-mesh/commit/a764fe0d36928cd830e79942f8ab57cd70d2602a),
  [`85e5071d0`](https://github.com/Urigo/graphql-mesh/commit/85e5071d084d5372830213511f55f4a30a17bb33),
  [`d9c5c1195`](https://github.com/Urigo/graphql-mesh/commit/d9c5c119522a1c4cad455d62818e07a2b8f41005),
  [`a764fe0d3`](https://github.com/Urigo/graphql-mesh/commit/a764fe0d36928cd830e79942f8ab57cd70d2602a),
  [`85e5071d0`](https://github.com/Urigo/graphql-mesh/commit/85e5071d084d5372830213511f55f4a30a17bb33),
  [`c55e68381`](https://github.com/Urigo/graphql-mesh/commit/c55e683816bd5668fa9e520e6e434363a2a78425),
  [`9a56eb45b`](https://github.com/Urigo/graphql-mesh/commit/9a56eb45bcbaa1eb58d9d7537b5d08ca4fef658f)]:
  - @graphql-mesh/cross-helpers@0.2.9
  - @graphql-mesh/merger-bare@0.15.46
  - @graphql-mesh/merger-stitching@0.17.6
  - @graphql-mesh/runtime@0.44.31
  - @graphql-mesh/store@0.8.62
  - @graphql-mesh/types@0.85.7
  - @graphql-mesh/utils@0.42.6
  - @graphql-mesh/cache-localforage@0.6.60

## 8.0.30

### Patch Changes

- [#4765](https://github.com/Urigo/graphql-mesh/pull/4765)
  [`f26714af8`](https://github.com/Urigo/graphql-mesh/commit/f26714af8afff2eb5384f7294f5d8856eb5cf20a)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@8.13.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.13.1)
    (from `8.13.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@7.8.2` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.8.2) (from
    `7.8.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/code-file-loader@7.3.8` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.8)
    (from `7.3.7`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@7.5.7` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/7.5.7)
    (from `7.5.6`, in `dependencies`)
- Updated dependencies
  [[`f26714af8`](https://github.com/Urigo/graphql-mesh/commit/f26714af8afff2eb5384f7294f5d8856eb5cf20a),
  [`f26714af8`](https://github.com/Urigo/graphql-mesh/commit/f26714af8afff2eb5384f7294f5d8856eb5cf20a),
  [`f26714af8`](https://github.com/Urigo/graphql-mesh/commit/f26714af8afff2eb5384f7294f5d8856eb5cf20a),
  [`f26714af8`](https://github.com/Urigo/graphql-mesh/commit/f26714af8afff2eb5384f7294f5d8856eb5cf20a),
  [`f26714af8`](https://github.com/Urigo/graphql-mesh/commit/f26714af8afff2eb5384f7294f5d8856eb5cf20a),
  [`f26714af8`](https://github.com/Urigo/graphql-mesh/commit/f26714af8afff2eb5384f7294f5d8856eb5cf20a),
  [`f26714af8`](https://github.com/Urigo/graphql-mesh/commit/f26714af8afff2eb5384f7294f5d8856eb5cf20a)]:
  - @graphql-mesh/cross-helpers@0.2.8
  - @graphql-mesh/merger-bare@0.15.45
  - @graphql-mesh/merger-stitching@0.17.5
  - @graphql-mesh/runtime@0.44.30
  - @graphql-mesh/store@0.8.61
  - @graphql-mesh/types@0.85.6
  - @graphql-mesh/utils@0.42.5
  - @graphql-mesh/cache-localforage@0.6.59

## 8.0.29

### Patch Changes

- Updated dependencies
  [[`d5f2d950e`](https://github.com/Urigo/graphql-mesh/commit/d5f2d950e6318a74c062c9dbc436d5e9c0e8d59d)]:
  - @graphql-mesh/utils@0.42.4
  - @graphql-mesh/cache-localforage@0.6.58
  - @graphql-mesh/merger-bare@0.15.44
  - @graphql-mesh/merger-stitching@0.17.4
  - @graphql-mesh/runtime@0.44.29
  - @graphql-mesh/store@0.8.60
  - @graphql-mesh/types@0.85.5

## 8.0.28

### Patch Changes

- [#4745](https://github.com/Urigo/graphql-mesh/pull/4745)
  [`bfedc23d9`](https://github.com/Urigo/graphql-mesh/commit/bfedc23d978089d15d9b67320fde0e6f5ac762fd)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@8.13.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.13.0)
    (from `8.12.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@7.8.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.8.1) (from
    `7.8.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/code-file-loader@7.3.7` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.7)
    (from `7.3.6`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@7.5.6` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/7.5.6)
    (from `7.5.5`, in `dependencies`)

- [#4748](https://github.com/Urigo/graphql-mesh/pull/4748)
  [`305dd2262`](https://github.com/Urigo/graphql-mesh/commit/305dd2262054f4173384c0af8f90e8879411bbe0)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@envelop/core@3.0.3` ↗︎](https://www.npmjs.com/package/@envelop/core/v/3.0.3) (from `3.0.2`, in
    `dependencies`)
- Updated dependencies
  [[`bfedc23d9`](https://github.com/Urigo/graphql-mesh/commit/bfedc23d978089d15d9b67320fde0e6f5ac762fd),
  [`bfedc23d9`](https://github.com/Urigo/graphql-mesh/commit/bfedc23d978089d15d9b67320fde0e6f5ac762fd),
  [`bfedc23d9`](https://github.com/Urigo/graphql-mesh/commit/bfedc23d978089d15d9b67320fde0e6f5ac762fd),
  [`bfedc23d9`](https://github.com/Urigo/graphql-mesh/commit/bfedc23d978089d15d9b67320fde0e6f5ac762fd),
  [`305dd2262`](https://github.com/Urigo/graphql-mesh/commit/305dd2262054f4173384c0af8f90e8879411bbe0),
  [`bfedc23d9`](https://github.com/Urigo/graphql-mesh/commit/bfedc23d978089d15d9b67320fde0e6f5ac762fd),
  [`bfedc23d9`](https://github.com/Urigo/graphql-mesh/commit/bfedc23d978089d15d9b67320fde0e6f5ac762fd),
  [`bfedc23d9`](https://github.com/Urigo/graphql-mesh/commit/bfedc23d978089d15d9b67320fde0e6f5ac762fd)]:
  - @graphql-mesh/cross-helpers@0.2.7
  - @graphql-mesh/merger-bare@0.15.43
  - @graphql-mesh/merger-stitching@0.17.3
  - @graphql-mesh/runtime@0.44.28
  - @graphql-mesh/store@0.8.59
  - @graphql-mesh/types@0.85.4
  - @graphql-mesh/utils@0.42.3
  - @graphql-mesh/cache-localforage@0.6.57

## 8.0.27

### Patch Changes

- [#4732](https://github.com/Urigo/graphql-mesh/pull/4732)
  [`704a0bd6e`](https://github.com/Urigo/graphql-mesh/commit/704a0bd6e904b4f46a24f8844834adb3bd501e56)
  Thanks [@gilgardosh](https://github.com/gilgardosh)! - dependencies updates:
  - Updated dependency
    [`@graphql-mesh/cache-localforage@0.6.55` ↗︎](https://www.npmjs.com/package/@graphql-mesh/cache-localforage/v/0.6.55)
    (from `0.6.54`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/merger-bare@0.15.41` ↗︎](https://www.npmjs.com/package/@graphql-mesh/merger-bare/v/0.15.41)
    (from `0.15.40`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/merger-stitching@0.17.1` ↗︎](https://www.npmjs.com/package/@graphql-mesh/merger-stitching/v/0.17.1)
    (from `0.17.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/types@0.85.2` ↗︎](https://www.npmjs.com/package/@graphql-mesh/types/v/0.85.2)
    (from `0.85.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/store@0.8.57` ↗︎](https://www.npmjs.com/package/@graphql-mesh/store/v/0.8.57)
    (from `0.8.56`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/utils@0.42.1` ↗︎](https://www.npmjs.com/package/@graphql-mesh/utils/v/0.42.1)
    (from `0.42.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/runtime@^0.44.26` ↗︎](https://www.npmjs.com/package/@graphql-mesh/runtime/v/0.44.26)
    (from `^0.44.24`, in `peerDependencies`)
- Updated dependencies
  [[`704a0bd6e`](https://github.com/Urigo/graphql-mesh/commit/704a0bd6e904b4f46a24f8844834adb3bd501e56),
  [`704a0bd6e`](https://github.com/Urigo/graphql-mesh/commit/704a0bd6e904b4f46a24f8844834adb3bd501e56),
  [`704a0bd6e`](https://github.com/Urigo/graphql-mesh/commit/704a0bd6e904b4f46a24f8844834adb3bd501e56),
  [`704a0bd6e`](https://github.com/Urigo/graphql-mesh/commit/704a0bd6e904b4f46a24f8844834adb3bd501e56),
  [`704a0bd6e`](https://github.com/Urigo/graphql-mesh/commit/704a0bd6e904b4f46a24f8844834adb3bd501e56),
  [`704a0bd6e`](https://github.com/Urigo/graphql-mesh/commit/704a0bd6e904b4f46a24f8844834adb3bd501e56),
  [`704a0bd6e`](https://github.com/Urigo/graphql-mesh/commit/704a0bd6e904b4f46a24f8844834adb3bd501e56)]:
  - @graphql-mesh/cache-localforage@0.6.56
  - @graphql-mesh/merger-bare@0.15.42
  - @graphql-mesh/merger-stitching@0.17.2
  - @graphql-mesh/runtime@0.44.27
  - @graphql-mesh/store@0.8.58
  - @graphql-mesh/types@0.85.3
  - @graphql-mesh/utils@0.42.2

## 8.0.26

### Patch Changes

- [#4728](https://github.com/Urigo/graphql-mesh/pull/4728)
  [`c72d904dc`](https://github.com/Urigo/graphql-mesh/commit/c72d904dc11adfd3b6ee1695b1aaeae6ab64e1e9)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/load@7.8.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.8.0) (from
    `7.7.7`, in `dependencies`)
  - Updated dependency
    [`@whatwg-node/fetch@^0.5.0` ↗︎](https://www.npmjs.com/package/@whatwg-node/fetch/v/0.5.0) (from
    `^0.4.6`, in `dependencies`)

- [`09c286994`](https://github.com/Urigo/graphql-mesh/commit/09c28699441cda92f79e4e9b8464e7be5f46a786)
  Thanks [@ardatan](https://github.com/ardatan)! - Fix on handling envelop plugins

- Updated dependencies
  [[`c72d904dc`](https://github.com/Urigo/graphql-mesh/commit/c72d904dc11adfd3b6ee1695b1aaeae6ab64e1e9),
  [`09c286994`](https://github.com/Urigo/graphql-mesh/commit/09c28699441cda92f79e4e9b8464e7be5f46a786)]:
  - @graphql-mesh/runtime@0.44.26
  - @graphql-mesh/types@0.85.2
  - @graphql-mesh/utils@0.42.1
  - @graphql-mesh/cache-localforage@0.6.55
  - @graphql-mesh/merger-bare@0.15.41
  - @graphql-mesh/merger-stitching@0.17.1
  - @graphql-mesh/store@0.8.57

## 8.0.25

### Patch Changes

- Updated dependencies
  [[`e35f4701f`](https://github.com/Urigo/graphql-mesh/commit/e35f4701f6a385cacd03ec313f1fc0e4bc4c7ccf)]:
  - @graphql-mesh/merger-stitching@0.17.0
  - @graphql-mesh/merger-bare@0.15.40

## 8.0.24

### Patch Changes

- Updated dependencies
  [[`398af2bf6`](https://github.com/Urigo/graphql-mesh/commit/398af2bf602182ca315bc8d99d2237ad1a16ee48),
  [`1d61fbcec`](https://github.com/Urigo/graphql-mesh/commit/1d61fbcecb8d5b286bb1c2e727bdf7d233c566da)]:
  - @graphql-mesh/runtime@0.44.24
  - @graphql-mesh/types@0.85.1
  - @graphql-mesh/utils@0.42.0
  - @graphql-mesh/cache-localforage@0.6.54
  - @graphql-mesh/merger-bare@0.15.39
  - @graphql-mesh/merger-stitching@0.16.37
  - @graphql-mesh/store@0.8.56

## 8.0.23

### Patch Changes

- Updated dependencies
  [[`c751c3345`](https://github.com/Urigo/graphql-mesh/commit/c751c334573bee8d2321e95f4a3f5fccb84380f8),
  [`c82a1c158`](https://github.com/Urigo/graphql-mesh/commit/c82a1c15873f59837a670186590d0723e5574d11)]:
  - @graphql-mesh/cache-localforage@0.6.53
  - @graphql-mesh/runtime@0.44.23

## 8.0.22

### Patch Changes

- [#4673](https://github.com/Urigo/graphql-mesh/pull/4673)
  [`299770a78`](https://github.com/Urigo/graphql-mesh/commit/299770a781211badd594e2f3c88bf1e66736b170)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@envelop/core@3.0.1` ↗︎](https://www.npmjs.com/package/@envelop/core/v/3.0.1) (from `2.6.0`, in
    `dependencies`)

- [#4689](https://github.com/Urigo/graphql-mesh/pull/4689)
  [`2b619b732`](https://github.com/Urigo/graphql-mesh/commit/2b619b732d35355855b4a4175a0c3050f14d9fda)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@envelop/core@3.0.2` ↗︎](https://www.npmjs.com/package/@envelop/core/v/3.0.2) (from `3.0.1`, in
    `dependencies`)
- Updated dependencies
  [[`299770a78`](https://github.com/Urigo/graphql-mesh/commit/299770a781211badd594e2f3c88bf1e66736b170),
  [`db9005a50`](https://github.com/Urigo/graphql-mesh/commit/db9005a50d9e2f4b60fc5345e387646f4feb1bf2),
  [`2b619b732`](https://github.com/Urigo/graphql-mesh/commit/2b619b732d35355855b4a4175a0c3050f14d9fda),
  [`858135646`](https://github.com/Urigo/graphql-mesh/commit/8581356462ae06b2acff96330aabf458f21e7a63),
  [`858135646`](https://github.com/Urigo/graphql-mesh/commit/8581356462ae06b2acff96330aabf458f21e7a63)]:
  - @graphql-mesh/runtime@0.44.22

## 8.0.21

### Patch Changes

- Updated dependencies
  [[`6fb57d3ba`](https://github.com/Urigo/graphql-mesh/commit/6fb57d3ba6ce68e47d9f5dbf54e57d178441fa18),
  [`814f2d516`](https://github.com/Urigo/graphql-mesh/commit/814f2d51692df593fcf368765e9c8a0ce99f46bd)]:
  - @graphql-mesh/types@0.85.0
  - @graphql-mesh/cache-localforage@0.6.52
  - @graphql-mesh/merger-bare@0.15.38
  - @graphql-mesh/merger-stitching@0.16.36
  - @graphql-mesh/runtime@0.44.21
  - @graphql-mesh/store@0.8.55
  - @graphql-mesh/utils@0.41.22

## 8.0.20

### Patch Changes

- Updated dependencies
  [[`637e9e9d8`](https://github.com/Urigo/graphql-mesh/commit/637e9e9d8a702cf28cde48137a0f73bab7628f6d)]:
  - @graphql-mesh/types@0.84.10
  - @graphql-mesh/cache-localforage@0.6.51
  - @graphql-mesh/merger-bare@0.15.37
  - @graphql-mesh/merger-stitching@0.16.35
  - @graphql-mesh/runtime@0.44.20
  - @graphql-mesh/store@0.8.54
  - @graphql-mesh/utils@0.41.21

## 8.0.19

### Patch Changes

- [#4641](https://github.com/Urigo/graphql-mesh/pull/4641)
  [`bb54ecc1a`](https://github.com/Urigo/graphql-mesh/commit/bb54ecc1a5e69584bd4c41bf26484afcd70e7bc5)
  Thanks [@ardatan](https://github.com/ardatan)! - Support GraphQL Yoga plugins in declarative API

  Now you can use any GraphQL Yoga plugin in Mesh configuration.

  For example `@graphql-yoga/plugin-apollo-inline-trace` can be used like below;

  ```yaml
  plugins:
    - apolloInlineTrace: {}
  ```

## 8.0.18

### Patch Changes

- Updated dependencies
  [[`dd831a7d1`](https://github.com/Urigo/graphql-mesh/commit/dd831a7d1256400d1b7441cfb99b517cf856ce5b)]:
  - @graphql-mesh/types@0.84.9
  - @graphql-mesh/cache-localforage@0.6.50
  - @graphql-mesh/merger-bare@0.15.36
  - @graphql-mesh/merger-stitching@0.16.34
  - @graphql-mesh/runtime@0.44.19
  - @graphql-mesh/store@0.8.53
  - @graphql-mesh/utils@0.41.20

## 8.0.17

### Patch Changes

- Updated dependencies
  [[`5b44abcd2`](https://github.com/Urigo/graphql-mesh/commit/5b44abcd2aaa765ee329539112d9dface063efa6)]:
  - @graphql-mesh/utils@0.41.19
  - @graphql-mesh/cache-localforage@0.6.49
  - @graphql-mesh/merger-bare@0.15.35
  - @graphql-mesh/merger-stitching@0.16.33
  - @graphql-mesh/runtime@0.44.18
  - @graphql-mesh/store@0.8.52
  - @graphql-mesh/types@0.84.8

## 8.0.16

### Patch Changes

- Updated dependencies
  [[`ffb301435`](https://github.com/Urigo/graphql-mesh/commit/ffb3014353c17d23a03cf8001eba606c85c2043f),
  [`ffb301435`](https://github.com/Urigo/graphql-mesh/commit/ffb3014353c17d23a03cf8001eba606c85c2043f),
  [`ffb301435`](https://github.com/Urigo/graphql-mesh/commit/ffb3014353c17d23a03cf8001eba606c85c2043f),
  [`ffb301435`](https://github.com/Urigo/graphql-mesh/commit/ffb3014353c17d23a03cf8001eba606c85c2043f)]:
  - @graphql-mesh/merger-stitching@0.16.32
  - @graphql-mesh/runtime@0.44.16
  - @graphql-mesh/types@0.84.7
  - @graphql-mesh/utils@0.41.18
  - @graphql-mesh/merger-bare@0.15.34
  - @graphql-mesh/cache-localforage@0.6.48
  - @graphql-mesh/store@0.8.51

## 8.0.15

### Patch Changes

- Updated dependencies
  [[`31a64714a`](https://github.com/Urigo/graphql-mesh/commit/31a64714a3e47dc41b950b3e1cfd1a49e7ff2d8a),
  [`31a64714a`](https://github.com/Urigo/graphql-mesh/commit/31a64714a3e47dc41b950b3e1cfd1a49e7ff2d8a),
  [`31a64714a`](https://github.com/Urigo/graphql-mesh/commit/31a64714a3e47dc41b950b3e1cfd1a49e7ff2d8a),
  [`31a64714a`](https://github.com/Urigo/graphql-mesh/commit/31a64714a3e47dc41b950b3e1cfd1a49e7ff2d8a),
  [`31a64714a`](https://github.com/Urigo/graphql-mesh/commit/31a64714a3e47dc41b950b3e1cfd1a49e7ff2d8a)]:
  - @graphql-mesh/merger-stitching@0.16.31
  - @graphql-mesh/runtime@0.44.15
  - @graphql-mesh/types@0.84.6
  - @graphql-mesh/utils@0.41.17
  - @graphql-mesh/merger-bare@0.15.33
  - @graphql-mesh/cache-localforage@0.6.47
  - @graphql-mesh/store@0.8.50

## 8.0.14

### Patch Changes

- Updated dependencies
  [[`88ab8f9ae`](https://github.com/Urigo/graphql-mesh/commit/88ab8f9ae32a4d0f52c978d625082abe075bebe4),
  [`1a8e80870`](https://github.com/Urigo/graphql-mesh/commit/1a8e8087039646b7ccf02d76cbed134854271516)]:
  - @graphql-mesh/utils@0.41.16
  - @graphql-mesh/runtime@0.44.14
  - @graphql-mesh/cache-localforage@0.6.46
  - @graphql-mesh/merger-bare@0.15.32
  - @graphql-mesh/merger-stitching@0.16.30
  - @graphql-mesh/store@0.8.49
  - @graphql-mesh/types@0.84.5

## 8.0.13

### Patch Changes

- Updated dependencies
  [[`186e37bcd`](https://github.com/Urigo/graphql-mesh/commit/186e37bcd94c6eae16b30abd2f4c8b04d2ef422e)]:
  - @graphql-mesh/utils@0.41.15
  - @graphql-mesh/cache-localforage@0.6.45
  - @graphql-mesh/merger-bare@0.15.31
  - @graphql-mesh/merger-stitching@0.16.29
  - @graphql-mesh/runtime@0.44.13
  - @graphql-mesh/store@0.8.48
  - @graphql-mesh/types@0.84.4

## 8.0.12

### Patch Changes

- Updated dependencies
  [[`93f4ed55d`](https://github.com/Urigo/graphql-mesh/commit/93f4ed55de7b9f2a55e11bf1df4ab7b4c59b3825)]:
  - @graphql-mesh/utils@0.41.14
  - @graphql-mesh/cache-localforage@0.6.44
  - @graphql-mesh/merger-bare@0.15.30
  - @graphql-mesh/merger-stitching@0.16.28
  - @graphql-mesh/runtime@0.44.12
  - @graphql-mesh/store@0.8.47
  - @graphql-mesh/types@0.84.3

## 8.0.11

### Patch Changes

- Updated dependencies
  [[`ff251e4c7`](https://github.com/Urigo/graphql-mesh/commit/ff251e4c7654306d3030774447c991788768e148)]:
  - @graphql-mesh/types@0.84.2
  - @graphql-mesh/cache-localforage@0.6.43
  - @graphql-mesh/merger-bare@0.15.29
  - @graphql-mesh/merger-stitching@0.16.27
  - @graphql-mesh/runtime@0.44.11
  - @graphql-mesh/store@0.8.46
  - @graphql-mesh/utils@0.41.13

## 8.0.10

### Patch Changes

- Updated dependencies
  [[`b444a9c1c`](https://github.com/Urigo/graphql-mesh/commit/b444a9c1c5a48962f76e111b9121124847ea9db6)]:
  - @graphql-mesh/store@0.8.45
  - @graphql-mesh/merger-stitching@0.16.26
  - @graphql-mesh/types@0.84.1
  - @graphql-mesh/merger-bare@0.15.28
  - @graphql-mesh/cache-localforage@0.6.42
  - @graphql-mesh/runtime@0.44.10
  - @graphql-mesh/utils@0.41.12

## 8.0.9

### Patch Changes

- [#4502](https://github.com/Urigo/graphql-mesh/pull/4502)
  [`82f4b24fb`](https://github.com/Urigo/graphql-mesh/commit/82f4b24fbd64fb9bf0deb8990c153666a71f42aa)
  Thanks [@ardatan](https://github.com/ardatan)! - Fix TS issues on artifacts

## 8.0.8

### Patch Changes

- Updated dependencies
  [[`077e65c18`](https://github.com/Urigo/graphql-mesh/commit/077e65c1857aaefa2689f33decc9e72ded281c94),
  [`ee1cb6f76`](https://github.com/Urigo/graphql-mesh/commit/ee1cb6f7620f71fd824e69f4171cfef6c5d51794)]:
  - @graphql-mesh/types@0.84.0
  - @graphql-mesh/cache-localforage@0.6.41
  - @graphql-mesh/merger-bare@0.15.27
  - @graphql-mesh/merger-stitching@0.16.25
  - @graphql-mesh/runtime@0.44.9
  - @graphql-mesh/store@0.8.44
  - @graphql-mesh/utils@0.41.11

## 8.0.7

### Patch Changes

- Updated dependencies
  [[`15230bc53`](https://github.com/Urigo/graphql-mesh/commit/15230bc534e4f5e769b6f1210120472c98d842b5),
  [`15230bc53`](https://github.com/Urigo/graphql-mesh/commit/15230bc534e4f5e769b6f1210120472c98d842b5)]:
  - @graphql-mesh/merger-stitching@0.16.24
  - @graphql-mesh/runtime@0.44.7
  - @graphql-mesh/merger-bare@0.15.26

## 8.0.6

### Patch Changes

- Updated dependencies
  [[`39f440e36`](https://github.com/Urigo/graphql-mesh/commit/39f440e36018f98a41a37b5465ea6617c5fc6c7e),
  [`39f440e36`](https://github.com/Urigo/graphql-mesh/commit/39f440e36018f98a41a37b5465ea6617c5fc6c7e)]:
  - @graphql-mesh/merger-bare@0.15.25
  - @graphql-mesh/runtime@0.44.6

## 8.0.5

### Patch Changes

- Updated dependencies
  [[`add1020c9`](https://github.com/Urigo/graphql-mesh/commit/add1020c903fc47850054165968ee602fe2b3cc5)]:
  - @graphql-mesh/store@0.8.43
  - @graphql-mesh/merger-stitching@0.16.23
  - @graphql-mesh/types@0.83.5
  - @graphql-mesh/cache-localforage@0.6.40
  - @graphql-mesh/merger-bare@0.15.24
  - @graphql-mesh/runtime@0.44.5
  - @graphql-mesh/utils@0.41.10

## 8.0.4

### Patch Changes

- [#4439](https://github.com/Urigo/graphql-mesh/pull/4439)
  [`78599180d`](https://github.com/Urigo/graphql-mesh/commit/78599180d76f71e6d23114a0115e6338785a44d2)
  Thanks [@gilgardosh](https://github.com/gilgardosh)! - dependencies updates:
  - Updated dependency
    [`@graphql-mesh/cross-helpers@0.2.5` ↗︎](https://www.npmjs.com/package/@graphql-mesh/cross-helpers/v/0.2.5)
    (from `0.2.3`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/cache-localforage@0.6.38` ↗︎](https://www.npmjs.com/package/@graphql-mesh/cache-localforage/v/0.6.38)
    (from `0.6.32`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/merger-bare@0.15.22` ↗︎](https://www.npmjs.com/package/@graphql-mesh/merger-bare/v/0.15.22)
    (from `0.15.16`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/merger-stitching@0.16.21` ↗︎](https://www.npmjs.com/package/@graphql-mesh/merger-stitching/v/0.16.21)
    (from `0.16.15`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/types@0.83.3` ↗︎](https://www.npmjs.com/package/@graphql-mesh/types/v/0.83.3)
    (from `0.82.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/store@0.8.41` ↗︎](https://www.npmjs.com/package/@graphql-mesh/store/v/0.8.41)
    (from `0.8.35`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/utils@0.41.8` ↗︎](https://www.npmjs.com/package/@graphql-mesh/utils/v/0.41.8)
    (from `0.41.2`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@8.12.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.12.0)
    (from `8.10.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@7.7.7` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.7.7) (from
    `7.7.5`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/code-file-loader@7.3.6` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.6)
    (from `7.3.4`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@7.5.5` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/7.5.5)
    (from `7.5.3`, in `dependencies`)
  - Updated dependency
    [`@whatwg-node/fetch@0.4.2` ↗︎](https://www.npmjs.com/package/@whatwg-node/fetch/v/0.4.2) (from
    `0.3.2`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/runtime@^0.44.3` ↗︎](https://www.npmjs.com/package/@graphql-mesh/runtime/v/null)
    (from `^0.43.2`, in `peerDependencies`)

- [`317f6b454`](https://github.com/Urigo/graphql-mesh/commit/317f6b454db59e351cf6360df5575248cb579dd4)
  Thanks [@ardatan](https://github.com/ardatan)! - Bump fetch and server packages and avoid using
  Response.redirect which needs a full path but instead Response with Location header works better

- Updated dependencies
  [[`78599180d`](https://github.com/Urigo/graphql-mesh/commit/78599180d76f71e6d23114a0115e6338785a44d2),
  [`78599180d`](https://github.com/Urigo/graphql-mesh/commit/78599180d76f71e6d23114a0115e6338785a44d2),
  [`78599180d`](https://github.com/Urigo/graphql-mesh/commit/78599180d76f71e6d23114a0115e6338785a44d2),
  [`78599180d`](https://github.com/Urigo/graphql-mesh/commit/78599180d76f71e6d23114a0115e6338785a44d2),
  [`78599180d`](https://github.com/Urigo/graphql-mesh/commit/78599180d76f71e6d23114a0115e6338785a44d2),
  [`78599180d`](https://github.com/Urigo/graphql-mesh/commit/78599180d76f71e6d23114a0115e6338785a44d2),
  [`78599180d`](https://github.com/Urigo/graphql-mesh/commit/78599180d76f71e6d23114a0115e6338785a44d2),
  [`78599180d`](https://github.com/Urigo/graphql-mesh/commit/78599180d76f71e6d23114a0115e6338785a44d2),
  [`317f6b454`](https://github.com/Urigo/graphql-mesh/commit/317f6b454db59e351cf6360df5575248cb579dd4)]:
  - @graphql-mesh/cache-localforage@0.6.39
  - @graphql-mesh/cross-helpers@0.2.6
  - @graphql-mesh/merger-bare@0.15.23
  - @graphql-mesh/merger-stitching@0.16.22
  - @graphql-mesh/runtime@0.44.4
  - @graphql-mesh/store@0.8.42
  - @graphql-mesh/types@0.83.4
  - @graphql-mesh/utils@0.41.9

## 8.0.3

### Patch Changes

- [#4466](https://github.com/Urigo/graphql-mesh/pull/4466)
  [`6f52af1c2`](https://github.com/Urigo/graphql-mesh/commit/6f52af1c2d6bf0a9de555a4d535b459ff2d8987f)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@8.12.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.12.0)
    (from `8.11.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@7.7.7` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.7.7) (from
    `7.7.6`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/code-file-loader@7.3.6` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.6)
    (from `7.3.5`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@7.5.5` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/7.5.5)
    (from `7.5.4`, in `dependencies`)

- Updated dependencies
  [[`6f52af1c2`](https://github.com/Urigo/graphql-mesh/commit/6f52af1c2d6bf0a9de555a4d535b459ff2d8987f),
  [`6f52af1c2`](https://github.com/Urigo/graphql-mesh/commit/6f52af1c2d6bf0a9de555a4d535b459ff2d8987f),
  [`6f52af1c2`](https://github.com/Urigo/graphql-mesh/commit/6f52af1c2d6bf0a9de555a4d535b459ff2d8987f),
  [`6f52af1c2`](https://github.com/Urigo/graphql-mesh/commit/6f52af1c2d6bf0a9de555a4d535b459ff2d8987f),
  [`6f52af1c2`](https://github.com/Urigo/graphql-mesh/commit/6f52af1c2d6bf0a9de555a4d535b459ff2d8987f),
  [`6f52af1c2`](https://github.com/Urigo/graphql-mesh/commit/6f52af1c2d6bf0a9de555a4d535b459ff2d8987f),
  [`6f52af1c2`](https://github.com/Urigo/graphql-mesh/commit/6f52af1c2d6bf0a9de555a4d535b459ff2d8987f)]:
  - @graphql-mesh/cross-helpers@0.2.5
  - @graphql-mesh/merger-bare@0.15.22
  - @graphql-mesh/merger-stitching@0.16.21
  - @graphql-mesh/runtime@0.44.3
  - @graphql-mesh/store@0.8.41
  - @graphql-mesh/types@0.83.3
  - @graphql-mesh/utils@0.41.8
  - @graphql-mesh/cache-localforage@0.6.38

## 8.0.2

### Patch Changes

- Updated dependencies
  [[`d84f81d94`](https://github.com/Urigo/graphql-mesh/commit/d84f81d9487ce228125863b8b283adab75daff19),
  [`d84f81d94`](https://github.com/Urigo/graphql-mesh/commit/d84f81d9487ce228125863b8b283adab75daff19)]:
  - @graphql-mesh/runtime@0.44.2
  - @graphql-mesh/utils@0.41.7
  - @graphql-mesh/cache-localforage@0.6.37
  - @graphql-mesh/merger-bare@0.15.21
  - @graphql-mesh/merger-stitching@0.16.20
  - @graphql-mesh/store@0.8.40
  - @graphql-mesh/types@0.83.2

## 8.0.1

### Patch Changes

- [#4453](https://github.com/Urigo/graphql-mesh/pull/4453)
  [`2a3753b5a`](https://github.com/Urigo/graphql-mesh/commit/2a3753b5a4bd23c7c89f4f08a3e55093e24902a8)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@whatwg-node/fetch@0.4.2` ↗︎](https://www.npmjs.com/package/@whatwg-node/fetch/v/0.4.2) (from
    `0.3.2`, in `dependencies`)

- Updated dependencies
  [[`2a3753b5a`](https://github.com/Urigo/graphql-mesh/commit/2a3753b5a4bd23c7c89f4f08a3e55093e24902a8),
  [`2a3753b5a`](https://github.com/Urigo/graphql-mesh/commit/2a3753b5a4bd23c7c89f4f08a3e55093e24902a8)]:
  - @graphql-mesh/runtime@0.44.1
  - @graphql-mesh/utils@0.41.6
  - @graphql-mesh/cache-localforage@0.6.36
  - @graphql-mesh/merger-bare@0.15.20
  - @graphql-mesh/merger-stitching@0.16.19
  - @graphql-mesh/store@0.8.39
  - @graphql-mesh/types@0.83.1

## 8.0.0

### Patch Changes

- Updated dependencies
  [[`a56ebcec5`](https://github.com/Urigo/graphql-mesh/commit/a56ebcec503402fbdb3d4e3561fd2e38e4dd5c43),
  [`24afabece`](https://github.com/Urigo/graphql-mesh/commit/24afabece51aee171f902776d3f59b4a17026c49),
  [`44b868196`](https://github.com/Urigo/graphql-mesh/commit/44b86819695a298e60b1d7b6c54ae2772e8f1588)]:
  - @graphql-mesh/types@0.83.0
  - @graphql-mesh/runtime@0.44.0
  - @graphql-mesh/cache-localforage@0.6.35
  - @graphql-mesh/merger-bare@0.15.19
  - @graphql-mesh/merger-stitching@0.16.18
  - @graphql-mesh/store@0.8.38
  - @graphql-mesh/utils@0.41.5

## 7.1.4

### Patch Changes

- [#4443](https://github.com/Urigo/graphql-mesh/pull/4443)
  [`9dac0d835`](https://github.com/Urigo/graphql-mesh/commit/9dac0d8355148d86d75bceb4c4983960e8063c53)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@8.11.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.11.0)
    (from `8.10.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@7.7.6` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.7.6) (from
    `7.7.5`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/code-file-loader@7.3.5` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.5)
    (from `7.3.4`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@7.5.4` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/7.5.4)
    (from `7.5.3`, in `dependencies`)

- Updated dependencies
  [[`9dac0d835`](https://github.com/Urigo/graphql-mesh/commit/9dac0d8355148d86d75bceb4c4983960e8063c53),
  [`9dac0d835`](https://github.com/Urigo/graphql-mesh/commit/9dac0d8355148d86d75bceb4c4983960e8063c53),
  [`9dac0d835`](https://github.com/Urigo/graphql-mesh/commit/9dac0d8355148d86d75bceb4c4983960e8063c53),
  [`9dac0d835`](https://github.com/Urigo/graphql-mesh/commit/9dac0d8355148d86d75bceb4c4983960e8063c53),
  [`9dac0d835`](https://github.com/Urigo/graphql-mesh/commit/9dac0d8355148d86d75bceb4c4983960e8063c53),
  [`9dac0d835`](https://github.com/Urigo/graphql-mesh/commit/9dac0d8355148d86d75bceb4c4983960e8063c53),
  [`9dac0d835`](https://github.com/Urigo/graphql-mesh/commit/9dac0d8355148d86d75bceb4c4983960e8063c53)]:
  - @graphql-mesh/cross-helpers@0.2.4
  - @graphql-mesh/merger-bare@0.15.18
  - @graphql-mesh/merger-stitching@0.16.17
  - @graphql-mesh/runtime@0.43.4
  - @graphql-mesh/store@0.8.37
  - @graphql-mesh/types@0.82.3
  - @graphql-mesh/utils@0.41.4
  - @graphql-mesh/cache-localforage@0.6.34

## 7.1.3

### Patch Changes

- Updated dependencies
  [[`b9bb80094`](https://github.com/Urigo/graphql-mesh/commit/b9bb8009407d27440267a5e9a7ec5dbfecc9bf8f)]:
  - @graphql-mesh/types@0.82.2
  - @graphql-mesh/cache-localforage@0.6.33
  - @graphql-mesh/merger-bare@0.15.17
  - @graphql-mesh/merger-stitching@0.16.16
  - @graphql-mesh/runtime@0.43.3
  - @graphql-mesh/store@0.8.36
  - @graphql-mesh/utils@0.41.3

## 7.1.2

### Patch Changes

- [#4434](https://github.com/Urigo/graphql-mesh/pull/4434)
  [`14c2c4830`](https://github.com/Urigo/graphql-mesh/commit/14c2c4830aa1994dadf4ae4a425e97aedb27fb76)
  Thanks [@ardatan](https://github.com/ardatan)! - Deduplicate imports in the artifacts to prevent
  `Identifier 'X' has already been declared.` error

## 7.1.1

### Patch Changes

- [#4418](https://github.com/Urigo/graphql-mesh/pull/4418)
  [`59dbb1985`](https://github.com/Urigo/graphql-mesh/commit/59dbb1985b07a250f0113d70e0f55e467dc17812)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@envelop/core@2.6.0` ↗︎](https://www.npmjs.com/package/@envelop/core/v/2.6.0) (from `2.5.0`, in
    `dependencies`)

- Updated dependencies
  [[`59dbb1985`](https://github.com/Urigo/graphql-mesh/commit/59dbb1985b07a250f0113d70e0f55e467dc17812),
  [`3165827f7`](https://github.com/Urigo/graphql-mesh/commit/3165827f74b48a914b9604b024cd1318c211aa14)]:
  - @graphql-mesh/runtime@0.43.2
  - @graphql-mesh/types@0.82.1
  - @graphql-mesh/cache-localforage@0.6.32
  - @graphql-mesh/merger-bare@0.15.16
  - @graphql-mesh/merger-stitching@0.16.15
  - @graphql-mesh/store@0.8.35
  - @graphql-mesh/utils@0.41.2

## 7.1.0

### Minor Changes

- [#4411](https://github.com/Urigo/graphql-mesh/pull/4411)
  [`ca7994fad`](https://github.com/Urigo/graphql-mesh/commit/ca7994fad35d8d88e66117cb166e329ccda09bf9)
  Thanks [@ardatan](https://github.com/ardatan)! - Plugin factories now can return promises

### Patch Changes

- Updated dependencies
  [[`ca7994fad`](https://github.com/Urigo/graphql-mesh/commit/ca7994fad35d8d88e66117cb166e329ccda09bf9),
  [`ca7994fad`](https://github.com/Urigo/graphql-mesh/commit/ca7994fad35d8d88e66117cb166e329ccda09bf9)]:
  - @graphql-mesh/types@0.82.0
  - @graphql-mesh/cache-localforage@0.6.31
  - @graphql-mesh/merger-bare@0.15.15
  - @graphql-mesh/merger-stitching@0.16.14
  - @graphql-mesh/runtime@0.43.1
  - @graphql-mesh/store@0.8.34
  - @graphql-mesh/utils@0.41.1

## 7.0.0

### Minor Changes

- [`3d8d45685`](https://github.com/Urigo/graphql-mesh/commit/3d8d45685741ca132104de7c8a37ac92b407c2f9)
  Thanks [@ardatan](https://github.com/ardatan)! - Now types of each source are located in their own
  directory inside the artifacts

- [#4404](https://github.com/Urigo/graphql-mesh/pull/4404)
  [`d87907736`](https://github.com/Urigo/graphql-mesh/commit/d87907736588520628acb32d9a83e3d39dba7b2f)
  Thanks [@ardatan](https://github.com/ardatan)! - New `onFetch` hook!

### Patch Changes

- [#4380](https://github.com/Urigo/graphql-mesh/pull/4380)
  [`e69462cac`](https://github.com/Urigo/graphql-mesh/commit/e69462cac667c4ffb2d9ba35adeef15264d263fd)
  Thanks [@gilgardosh](https://github.com/gilgardosh)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@8.10.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.10.1)
    (from `8.10.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@7.7.5` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.7.5) (from
    `7.7.4`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/code-file-loader@7.3.4` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.4)
    (from `7.3.3`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@7.5.3` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/7.5.3)
    (from `7.5.2`, in `dependencies`)

- [#4389](https://github.com/Urigo/graphql-mesh/pull/4389)
  [`12ae4469a`](https://github.com/Urigo/graphql-mesh/commit/12ae4469aa89d613bfd36a87579adc1ae62c4a1f)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@8.10.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.10.1)
    (from `8.10.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@7.7.5` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.7.5) (from
    `7.7.4`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/code-file-loader@7.3.4` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.4)
    (from `7.3.3`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@7.5.3` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/7.5.3)
    (from `7.5.2`, in `dependencies`)

- [#4404](https://github.com/Urigo/graphql-mesh/pull/4404)
  [`d87907736`](https://github.com/Urigo/graphql-mesh/commit/d87907736588520628acb32d9a83e3d39dba7b2f)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Added dependency
    [`@whatwg-node/fetch@0.3.2` ↗︎](https://www.npmjs.com/package/@whatwg-node/fetch/v/0.3.2) (to
    `dependencies`)

- Updated dependencies
  [[`e69462cac`](https://github.com/Urigo/graphql-mesh/commit/e69462cac667c4ffb2d9ba35adeef15264d263fd),
  [`12ae4469a`](https://github.com/Urigo/graphql-mesh/commit/12ae4469aa89d613bfd36a87579adc1ae62c4a1f),
  [`e69462cac`](https://github.com/Urigo/graphql-mesh/commit/e69462cac667c4ffb2d9ba35adeef15264d263fd),
  [`12ae4469a`](https://github.com/Urigo/graphql-mesh/commit/12ae4469aa89d613bfd36a87579adc1ae62c4a1f),
  [`e69462cac`](https://github.com/Urigo/graphql-mesh/commit/e69462cac667c4ffb2d9ba35adeef15264d263fd),
  [`12ae4469a`](https://github.com/Urigo/graphql-mesh/commit/12ae4469aa89d613bfd36a87579adc1ae62c4a1f),
  [`e69462cac`](https://github.com/Urigo/graphql-mesh/commit/e69462cac667c4ffb2d9ba35adeef15264d263fd),
  [`12ae4469a`](https://github.com/Urigo/graphql-mesh/commit/12ae4469aa89d613bfd36a87579adc1ae62c4a1f),
  [`d87907736`](https://github.com/Urigo/graphql-mesh/commit/d87907736588520628acb32d9a83e3d39dba7b2f),
  [`e69462cac`](https://github.com/Urigo/graphql-mesh/commit/e69462cac667c4ffb2d9ba35adeef15264d263fd),
  [`12ae4469a`](https://github.com/Urigo/graphql-mesh/commit/12ae4469aa89d613bfd36a87579adc1ae62c4a1f),
  [`e69462cac`](https://github.com/Urigo/graphql-mesh/commit/e69462cac667c4ffb2d9ba35adeef15264d263fd),
  [`12ae4469a`](https://github.com/Urigo/graphql-mesh/commit/12ae4469aa89d613bfd36a87579adc1ae62c4a1f),
  [`15f315959`](https://github.com/Urigo/graphql-mesh/commit/15f315959f4eb70327e3df4c97fa081b75021f5f),
  [`e69462cac`](https://github.com/Urigo/graphql-mesh/commit/e69462cac667c4ffb2d9ba35adeef15264d263fd),
  [`12ae4469a`](https://github.com/Urigo/graphql-mesh/commit/12ae4469aa89d613bfd36a87579adc1ae62c4a1f),
  [`df37c40f4`](https://github.com/Urigo/graphql-mesh/commit/df37c40f47c6c53949f5d5f71e062c09fe5e1bd0),
  [`d87907736`](https://github.com/Urigo/graphql-mesh/commit/d87907736588520628acb32d9a83e3d39dba7b2f),
  [`7a4023a2c`](https://github.com/Urigo/graphql-mesh/commit/7a4023a2cac2dacc8e78e10dabee65427b9a5e54),
  [`15f315959`](https://github.com/Urigo/graphql-mesh/commit/15f315959f4eb70327e3df4c97fa081b75021f5f)]:
  - @graphql-mesh/cross-helpers@0.2.3
  - @graphql-mesh/merger-bare@0.15.14
  - @graphql-mesh/merger-stitching@0.16.13
  - @graphql-mesh/runtime@0.43.0
  - @graphql-mesh/store@0.8.33
  - @graphql-mesh/types@0.81.0
  - @graphql-mesh/utils@0.41.0
  - @graphql-mesh/cache-localforage@0.6.30

## 6.2.0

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

- [#4356](https://github.com/Urigo/graphql-mesh/pull/4356)
  [`b5c59ffce`](https://github.com/Urigo/graphql-mesh/commit/b5c59ffceae7091f8d2b98ee548890acdbd57824)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Removed dependency
    [`@whatwg-node/fetch@^0.3.0` ↗︎](https://www.npmjs.com/package/@whatwg-node/fetch/v/null) (from
    `dependencies`)
  - Removed dependency [`fetchache@0.1.2` ↗︎](https://www.npmjs.com/package/fetchache/v/0.1.2) (from
    `dependencies`)

- Updated dependencies
  [[`b5c59ffce`](https://github.com/Urigo/graphql-mesh/commit/b5c59ffceae7091f8d2b98ee548890acdbd57824),
  [`b5c59ffce`](https://github.com/Urigo/graphql-mesh/commit/b5c59ffceae7091f8d2b98ee548890acdbd57824),
  [`be79b20a5`](https://github.com/Urigo/graphql-mesh/commit/be79b20a59b14d5d79bfeb260e4ecabc58c26efb),
  [`b5c59ffce`](https://github.com/Urigo/graphql-mesh/commit/b5c59ffceae7091f8d2b98ee548890acdbd57824)]:
  - @graphql-mesh/runtime@0.42.3
  - @graphql-mesh/utils@0.40.0
  - @graphql-mesh/types@0.80.2
  - @graphql-mesh/cache-localforage@0.6.29
  - @graphql-mesh/merger-bare@0.15.13
  - @graphql-mesh/merger-stitching@0.16.12
  - @graphql-mesh/store@0.8.32

## 6.1.0

### Minor Changes

- [#4353](https://github.com/Urigo/graphql-mesh/pull/4353)
  [`f23e14eba`](https://github.com/Urigo/graphql-mesh/commit/f23e14ebaf7c6a869207edc43b0e2a8114d0d21f)
  Thanks [@ardatan](https://github.com/ardatan)! - New flag for `mesh build`. You can set
  `mesh build --throwOnInvalidConfig=true` to make the CLI throw an exception if the configuration
  file is invalid per Mesh's configuration schema

### Patch Changes

- Updated dependencies
  [[`f23e14eba`](https://github.com/Urigo/graphql-mesh/commit/f23e14ebaf7c6a869207edc43b0e2a8114d0d21f)]:
  - @graphql-mesh/utils@0.39.0
  - @graphql-mesh/cache-localforage@0.6.28
  - @graphql-mesh/merger-bare@0.15.12
  - @graphql-mesh/merger-stitching@0.16.11
  - @graphql-mesh/runtime@0.42.2
  - @graphql-mesh/store@0.8.31
  - @graphql-mesh/types@0.80.1

## 6.0.1

### Patch Changes

- [#4348](https://github.com/Urigo/graphql-mesh/pull/4348)
  [`de7081cdb`](https://github.com/Urigo/graphql-mesh/commit/de7081cdbb4c6ddb8ff60ac15089a19f70ee3a3a)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@whatwg-node/fetch@^0.3.0` ↗︎](https://www.npmjs.com/package/@whatwg-node/fetch/v/null) (from
    `^0.2.7`, in `dependencies`)

- Updated dependencies
  [[`fd9356d31`](https://github.com/Urigo/graphql-mesh/commit/fd9356d31ace0bc411602a31e419a9091b6c3323),
  [`f882aca38`](https://github.com/Urigo/graphql-mesh/commit/f882aca388380ad9dff1d618424e8a36b8607319)]:
  - @graphql-mesh/runtime@0.42.1
  - @graphql-mesh/types@0.80.0
  - @graphql-mesh/cache-localforage@0.6.27
  - @graphql-mesh/merger-bare@0.15.11
  - @graphql-mesh/merger-stitching@0.16.10
  - @graphql-mesh/store@0.8.30
  - @graphql-mesh/utils@0.38.1

## 6.0.0

### Patch Changes

- Updated dependencies
  [[`209717f0b`](https://github.com/Urigo/graphql-mesh/commit/209717f0b87a56326cfd37fb9f26cb1ccbc47b1a),
  [`209717f0b`](https://github.com/Urigo/graphql-mesh/commit/209717f0b87a56326cfd37fb9f26cb1ccbc47b1a)]:
  - @graphql-mesh/runtime@0.42.0

## 5.1.8

### Patch Changes

- [#4314](https://github.com/Urigo/graphql-mesh/pull/4314)
  [`cbc00748e`](https://github.com/Urigo/graphql-mesh/commit/cbc00748e8538e17e83b1a858947ff6503c6d5c0)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@envelop/core@2.5.0` ↗︎](https://www.npmjs.com/package/@envelop/core/v/2.5.0) (from `2.4.2`, in
    `dependencies`)

- Updated dependencies
  [[`cbc00748e`](https://github.com/Urigo/graphql-mesh/commit/cbc00748e8538e17e83b1a858947ff6503c6d5c0),
  [`b162269f7`](https://github.com/Urigo/graphql-mesh/commit/b162269f70a90594962792ffaaa40d3a7ee9f4e4)]:
  - @graphql-mesh/runtime@0.41.10
  - @graphql-mesh/types@0.79.0
  - @graphql-mesh/utils@0.38.0
  - @graphql-mesh/cache-localforage@0.6.26
  - @graphql-mesh/merger-bare@0.15.10
  - @graphql-mesh/merger-stitching@0.16.9
  - @graphql-mesh/store@0.8.29

## 5.1.7

### Patch Changes

- [#4275](https://github.com/Urigo/graphql-mesh/pull/4275)
  [`a2e59dfdd`](https://github.com/Urigo/graphql-mesh/commit/a2e59dfdd70b8a7bc0e9d658ff1a53029757eaa2)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@8.10.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.10.0)
    (was `8.9.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@7.7.4` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.7.4) (was
    `7.7.3`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/code-file-loader@7.3.3` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.3)
    (was `7.3.2`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@7.5.2` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/7.5.2)
    (was `7.5.1`, in `dependencies`)

- Updated dependencies
  [[`a2e59dfdd`](https://github.com/Urigo/graphql-mesh/commit/a2e59dfdd70b8a7bc0e9d658ff1a53029757eaa2),
  [`a2e59dfdd`](https://github.com/Urigo/graphql-mesh/commit/a2e59dfdd70b8a7bc0e9d658ff1a53029757eaa2),
  [`991373717`](https://github.com/Urigo/graphql-mesh/commit/99137371708b7fe12b32dfcfe93d535507a7f968),
  [`a2e59dfdd`](https://github.com/Urigo/graphql-mesh/commit/a2e59dfdd70b8a7bc0e9d658ff1a53029757eaa2),
  [`991373717`](https://github.com/Urigo/graphql-mesh/commit/99137371708b7fe12b32dfcfe93d535507a7f968),
  [`a2e59dfdd`](https://github.com/Urigo/graphql-mesh/commit/a2e59dfdd70b8a7bc0e9d658ff1a53029757eaa2),
  [`991373717`](https://github.com/Urigo/graphql-mesh/commit/99137371708b7fe12b32dfcfe93d535507a7f968),
  [`a2e59dfdd`](https://github.com/Urigo/graphql-mesh/commit/a2e59dfdd70b8a7bc0e9d658ff1a53029757eaa2),
  [`a2e59dfdd`](https://github.com/Urigo/graphql-mesh/commit/a2e59dfdd70b8a7bc0e9d658ff1a53029757eaa2),
  [`991373717`](https://github.com/Urigo/graphql-mesh/commit/99137371708b7fe12b32dfcfe93d535507a7f968),
  [`a2e59dfdd`](https://github.com/Urigo/graphql-mesh/commit/a2e59dfdd70b8a7bc0e9d658ff1a53029757eaa2),
  [`991373717`](https://github.com/Urigo/graphql-mesh/commit/99137371708b7fe12b32dfcfe93d535507a7f968)]:
  - @graphql-mesh/cross-helpers@0.2.2
  - @graphql-mesh/merger-bare@0.15.9
  - @graphql-mesh/merger-stitching@0.16.8
  - @graphql-mesh/runtime@0.41.9
  - @graphql-mesh/store@0.8.28
  - @graphql-mesh/types@0.78.8
  - @graphql-mesh/utils@0.37.9
  - @graphql-mesh/cache-localforage@0.6.25

## 5.1.6

### Patch Changes

- [#4263](https://github.com/Urigo/graphql-mesh/pull/4263)
  [`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@8.9.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.9.1)
    (was `8.9.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@7.7.3` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.7.3) (was
    `7.7.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/code-file-loader@7.3.2` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.2)
    (was `7.3.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@7.5.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/7.5.1)
    (was `7.5.0`, in `dependencies`)

- Updated dependencies
  [[`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73),
  [`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73),
  [`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73),
  [`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73),
  [`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73),
  [`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73),
  [`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73),
  [`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73)]:
  - @graphql-mesh/cross-helpers@0.2.1
  - @graphql-mesh/merger-bare@0.15.8
  - @graphql-mesh/merger-stitching@0.16.7
  - @graphql-mesh/runtime@0.41.8
  - @graphql-mesh/store@0.8.27
  - @graphql-mesh/types@0.78.7
  - @graphql-mesh/utils@0.37.8
  - @graphql-mesh/cache-localforage@0.6.24

## 5.1.5

### Patch Changes

- Updated dependencies
  [[`02c018249`](https://github.com/Urigo/graphql-mesh/commit/02c0182498e60c78bee5c44c42dc897a739e8f18),
  [`f95036a33`](https://github.com/Urigo/graphql-mesh/commit/f95036a3360bd76d9f4b9e2725f4d344343fe41b)]:
  - @graphql-mesh/utils@0.37.7
  - @graphql-mesh/types@0.78.6
  - @graphql-mesh/cache-localforage@0.6.23
  - @graphql-mesh/merger-bare@0.15.7
  - @graphql-mesh/merger-stitching@0.16.6
  - @graphql-mesh/runtime@0.41.6
  - @graphql-mesh/store@0.8.26

## 5.1.4

### Patch Changes

- Updated dependencies [c88a34d82]
  - @graphql-mesh/types@0.78.5
  - @graphql-mesh/cache-localforage@0.6.22
  - @graphql-mesh/merger-bare@0.15.6
  - @graphql-mesh/merger-stitching@0.16.5
  - @graphql-mesh/runtime@0.41.5
  - @graphql-mesh/store@0.8.25
  - @graphql-mesh/utils@0.37.6

## 5.1.3

### Patch Changes

- a0adc23e9: Fix a bug that is causing the additional resolvers to be ignored when there is a single
  source with an executor(GraphQL handler e.g.) because resolvers are added to the schema while the
  execution should respect those.
- Updated dependencies [a0adc23e9]
  - @graphql-mesh/merger-bare@0.15.5

## 5.1.2

### Patch Changes

- Updated dependencies [30d046724]
  - @graphql-mesh/utils@0.37.5
  - @graphql-mesh/cache-localforage@0.6.21
  - @graphql-mesh/merger-bare@0.15.4
  - @graphql-mesh/merger-stitching@0.16.4
  - @graphql-mesh/runtime@0.41.4
  - @graphql-mesh/store@0.8.24
  - @graphql-mesh/types@0.78.4

## 5.1.1

### Patch Changes

- Updated dependencies [738e2f378]
  - @graphql-mesh/types@0.78.3
  - @graphql-mesh/cache-localforage@0.6.20
  - @graphql-mesh/merger-bare@0.15.3
  - @graphql-mesh/merger-stitching@0.16.3
  - @graphql-mesh/runtime@0.41.3
  - @graphql-mesh/store@0.8.23
  - @graphql-mesh/utils@0.37.4

## 5.1.0

### Minor Changes

- be1f8e964: Prioritize user port configuration over environment variable

### Patch Changes

- a2ef35c35: ** Use the new `@whatwg-node/fetch` package instead of `cross-undici-fetch`**

  `cross-undici-fetch` has been renamed to `@whatwg-node-fetch`. Now Mesh uses this new package.

  ** BREAKING: Drop `serve.handlers` in favor of the new plugin system **

  Now Mesh uses the new plugin system of GraphQL Yoga that uses WHATWG Fetch API instead of Node
  specific `serve.handlers`. That means you can use those plugins with any environment even if you
  are not using Node.js with `mesh start`.

  Please check our docs to see how you can migrate to the new usage.
  https://www.graphql-mesh.com/docs/guides/subscriptions-webhooks#handle-webhook-http-requests

- Updated dependencies [a2ef35c35]
  - @graphql-mesh/types@0.78.2
  - @graphql-mesh/utils@0.37.3
  - @graphql-mesh/cache-localforage@0.6.19
  - @graphql-mesh/merger-bare@0.15.2
  - @graphql-mesh/merger-stitching@0.16.2
  - @graphql-mesh/runtime@0.41.2
  - @graphql-mesh/store@0.8.22

## 5.0.1

### Patch Changes

- Updated dependencies [2e89d814b]
  - @graphql-mesh/runtime@0.41.1
  - @graphql-mesh/store@0.8.21
  - @graphql-mesh/merger-stitching@0.16.1
  - @graphql-mesh/types@0.78.1
  - @graphql-mesh/cache-localforage@0.6.18
  - @graphql-mesh/merger-bare@0.15.1
  - @graphql-mesh/utils@0.37.2

## 5.0.0

### Minor Changes

- ad22cbdac: Previously we were passing the executor and the schema as-is if there is only one
  source but if there is an additionalResolvers definition with `selectionSet`, we need the query
  planner of Schema Stitching so we need to use `stitching` merger even if there is one source.

### Patch Changes

- Updated dependencies [6e6fd4ab7]
- Updated dependencies [bcd9355ee]
  - @graphql-mesh/utils@0.37.1
  - @graphql-mesh/merger-bare@0.15.0
  - @graphql-mesh/merger-stitching@0.16.0
  - @graphql-mesh/runtime@0.41.0
  - @graphql-mesh/types@0.78.0
  - @graphql-mesh/cache-localforage@0.6.17
  - @graphql-mesh/store@0.8.20

## 4.0.0

### Patch Changes

- 0401c7617: Fix: Resolve `customFetch` properly and write the import statement properly in the
  artifacts

  If given `customFetch` path is relative, it wasn't reflected properly in the generated artifacts
  so artifacts were failing. Now it is resolved correctly based on the given working
  directory(`baseDir`).

- Updated dependencies [66f5d0189]
- Updated dependencies [0401c7617]
  - @graphql-mesh/types@0.77.1
  - @graphql-mesh/cross-helpers@0.2.0
  - @graphql-mesh/runtime@0.40.0
  - @graphql-mesh/utils@0.37.0
  - @graphql-mesh/cache-localforage@0.6.16
  - @graphql-mesh/merger-bare@0.14.2
  - @graphql-mesh/merger-stitching@0.15.60
  - @graphql-mesh/store@0.8.19

## 3.0.1

### Patch Changes

- Updated dependencies [12e1e5d72]
- Updated dependencies [12e1e5d72]
- Updated dependencies [12e1e5d72]
  - @graphql-mesh/cross-helpers@0.1.7
  - @graphql-mesh/types@0.77.0
  - @graphql-mesh/store@0.8.18
  - @graphql-mesh/utils@0.36.1
  - @graphql-mesh/cache-localforage@0.6.15
  - @graphql-mesh/merger-bare@0.14.1
  - @graphql-mesh/merger-stitching@0.15.59
  - @graphql-mesh/runtime@0.39.1

## 3.0.0

### Minor Changes

- ee592adbf: Directives Approach for Additional Type Definitions and Resolvers;

  Before we use declarative approach for `additionalResolvers` that is added besides
  `additionalTypeDefs` which might be confusing once the project grows. And now we introduce new
  `@resolveTo` directive which has the same declarative syntax inside the SDL instead of the
  configuration file.

  Before;

  ```yaml
  additionalTypeDefs: |
    extend type Book {
      author: Author
    }

  additionalResolvers:
    - targetTypeName: Book
      targetFieldName: author
      sourceName: Author
      sourceTypeName: Query
      sourceFieldName: authorById
      requiredSelectionSet: '{ id }'
      sourceArgs:
        id: '{root.id}'
  ```

  After:

  ```graphql
  extend type Book {
    author: Author @resolveTo(
      sourceName: "Author",
      sourceTypeName: "Query",
      sourceFieldName: "author",
      requiredSelectionSet: "{ id }",
      sourceArgs:
        id: "{root.id}"
    )
  }
  ```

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
  - @graphql-mesh/merger-bare@0.14.0
  - @graphql-mesh/runtime@0.39.0
  - @graphql-mesh/types@0.76.0
  - @graphql-mesh/cache-localforage@0.6.14
  - @graphql-mesh/merger-stitching@0.15.58
  - @graphql-mesh/store@0.8.17

## 2.0.0

### Minor Changes

- d4754ad08: Response Cache Plugin

### Patch Changes

- Updated dependencies [d4754ad08]
- Updated dependencies [2df026e90]
  - @graphql-mesh/runtime@0.38.0
  - @graphql-mesh/types@0.75.0
  - @graphql-mesh/cache-localforage@0.6.13
  - @graphql-mesh/merger-bare@0.13.55
  - @graphql-mesh/merger-stitching@0.15.57
  - @graphql-mesh/store@0.8.16
  - @graphql-mesh/utils@0.35.7

## 1.0.1

### Patch Changes

- ed9ba7f48: fix(config): generate artifacts by respecting the order of transforms & sources
- Updated dependencies [ed9ba7f48]
  - @graphql-mesh/types@0.74.2
  - @graphql-mesh/utils@0.35.6
  - @graphql-mesh/cache-localforage@0.6.12
  - @graphql-mesh/merger-bare@0.13.54
  - @graphql-mesh/merger-stitching@0.15.56
  - @graphql-mesh/runtime@0.37.1
  - @graphql-mesh/store@0.8.15

## 1.0.0

### Patch Changes

- Updated dependencies [ab93f1697]
  - @graphql-mesh/runtime@0.37.0

## 0.37.6

### Patch Changes

- 41cfb46b4: Dynamically import additional resolvers instead of static imports
- Updated dependencies [41cfb46b4]
  - @graphql-mesh/utils@0.35.5
  - @graphql-mesh/cache-localforage@0.6.11
  - @graphql-mesh/merger-bare@0.13.53
  - @graphql-mesh/merger-stitching@0.15.55
  - @graphql-mesh/runtime@0.36.1
  - @graphql-mesh/store@0.8.14
  - @graphql-mesh/types@0.74.1

## 1.0.0

### Patch Changes

- Updated dependencies [13b9b30f7]
  - @graphql-mesh/runtime@0.36.0
  - @graphql-mesh/types@0.74.0
  - @graphql-mesh/utils@0.35.4
  - @graphql-mesh/cache-localforage@0.6.10
  - @graphql-mesh/merger-bare@0.13.52
  - @graphql-mesh/merger-stitching@0.15.54
  - @graphql-mesh/store@0.8.13

## 0.37.5

### Patch Changes

- Updated dependencies [9733f490c]
  - @graphql-mesh/utils@0.35.3
  - @graphql-mesh/cache-localforage@0.6.9
  - @graphql-mesh/merger-bare@0.13.51
  - @graphql-mesh/merger-stitching@0.15.53
  - @graphql-mesh/runtime@0.35.4
  - @graphql-mesh/store@0.8.12
  - @graphql-mesh/types@0.73.3

## 0.37.4

### Patch Changes

- 2332ee785: Remove unused dependencies
- Updated dependencies [930bbd3ee]
  - @graphql-mesh/runtime@0.35.3

## 0.37.3

### Patch Changes

- d17d55881: fix(cli/config): use correct logger prefix

## 0.37.2

### Patch Changes

- 3c0366d2c: - Support import.meta.env instead of process.env for browsers
  - Ponyfill `util.inspect` only if it is not Node env
- Updated dependencies [3c0366d2c]
- Updated dependencies [3c0366d2c]
  - @graphql-mesh/cross-helpers@0.1.6
  - @graphql-mesh/utils@0.35.2
  - @graphql-mesh/store@0.8.11
  - @graphql-mesh/cache-localforage@0.6.8
  - @graphql-mesh/merger-bare@0.13.50
  - @graphql-mesh/merger-stitching@0.15.52
  - @graphql-mesh/runtime@0.35.2
  - @graphql-mesh/types@0.73.2

## 0.37.1

### Patch Changes

- Updated dependencies [abe9fcc41]
  - @graphql-mesh/utils@0.35.1
  - @graphql-mesh/cache-localforage@0.6.7
  - @graphql-mesh/merger-bare@0.13.49
  - @graphql-mesh/merger-stitching@0.15.51
  - @graphql-mesh/runtime@0.35.1
  - @graphql-mesh/store@0.8.10
  - @graphql-mesh/types@0.73.1

## 0.37.0

### Minor Changes

- 974e703e2: Generate more readable code and cleanup the artifacts

  No more export `documentsInSDL`, use `documents` array instead coming from `MeshInstance` No more
  export `rawConfig` but instead `rawServeConfig` to expose `ServeConfig`

- 893d526ab: POC: Mesh Declarative Plugin System

### Patch Changes

- 974e703e2: Cleanup dependencies
- Updated dependencies [974e703e2]
- Updated dependencies [19a99c055]
- Updated dependencies [974e703e2]
- Updated dependencies [974e703e2]
- Updated dependencies [893d526ab]
- Updated dependencies [974e703e2]
  - @graphql-mesh/merger-stitching@0.15.50
  - @graphql-mesh/runtime@0.35.0
  - @graphql-mesh/store@0.8.9
  - @graphql-mesh/types@0.73.0
  - @graphql-mesh/utils@0.35.0
  - @graphql-mesh/cache-localforage@0.6.6
  - @graphql-mesh/cross-helpers@0.1.5
  - @graphql-mesh/merger-bare@0.13.48

## 0.36.5

### Patch Changes

- Updated dependencies [43eb3d2c2]
  - @graphql-mesh/utils@0.34.10
  - @graphql-mesh/cache-localforage@0.6.5
  - @graphql-mesh/merger-bare@0.13.47
  - @graphql-mesh/merger-stitching@0.15.49
  - @graphql-mesh/runtime@0.34.10
  - @graphql-mesh/store@0.8.8
  - @graphql-mesh/types@0.72.5

## 0.36.4

### Patch Changes

- 55ad5ea44: Cleanup generated artifacts
- Updated dependencies [55ad5ea44]
  - @graphql-mesh/cache-localforage@0.6.4
  - @graphql-mesh/cross-helpers@0.1.4
  - @graphql-mesh/utils@0.34.9
  - @graphql-mesh/store@0.8.7
  - @graphql-mesh/merger-bare@0.13.46
  - @graphql-mesh/merger-stitching@0.15.48
  - @graphql-mesh/runtime@0.34.9
  - @graphql-mesh/types@0.72.4

## 0.36.3

### Patch Changes

- Updated dependencies [31efa964e]
  - @graphql-mesh/utils@0.34.8
  - @graphql-mesh/cache-localforage@0.6.3
  - @graphql-mesh/merger-bare@0.13.45
  - @graphql-mesh/merger-stitching@0.15.47
  - @graphql-mesh/runtime@0.34.8
  - @graphql-mesh/store@0.8.6
  - @graphql-mesh/types@0.72.3

## 0.36.2

### Patch Changes

- Updated dependencies [66b9b3ddc]
  - @graphql-mesh/cross-helpers@0.1.3
  - @graphql-mesh/store@0.8.5
  - @graphql-mesh/utils@0.34.7
  - @graphql-mesh/merger-stitching@0.15.46
  - @graphql-mesh/types@0.72.2
  - @graphql-mesh/cache-localforage@0.6.2
  - @graphql-mesh/merger-bare@0.13.44
  - @graphql-mesh/runtime@0.34.7

## 0.36.1

### Patch Changes

- Updated dependencies [b9beacca2]
  - @graphql-mesh/utils@0.34.6
  - @graphql-mesh/cache-localforage@0.6.1
  - @graphql-mesh/merger-bare@0.13.43
  - @graphql-mesh/merger-stitching@0.15.45
  - @graphql-mesh/runtime@0.34.6
  - @graphql-mesh/store@0.8.4
  - @graphql-mesh/types@0.72.1

## 0.36.0

### Minor Changes

- fa2542468: Use Localforage by default and drop inmemory-lru

### Patch Changes

- Updated dependencies [efe797ff9]
- Updated dependencies [fa2542468]
  - @graphql-mesh/runtime@0.34.5
  - @graphql-mesh/cache-localforage@0.6.0
  - @graphql-mesh/types@0.72.0
  - @graphql-mesh/merger-bare@0.13.42
  - @graphql-mesh/merger-stitching@0.15.44
  - @graphql-mesh/store@0.8.3
  - @graphql-mesh/utils@0.34.5

## 0.35.4

### Patch Changes

- Updated dependencies [ddbbec8a8]
  - @graphql-mesh/utils@0.34.4
  - @graphql-mesh/cache-inmemory-lru@0.6.18
  - @graphql-mesh/merger-bare@0.13.41
  - @graphql-mesh/merger-stitching@0.15.43
  - @graphql-mesh/runtime@0.34.4
  - @graphql-mesh/store@0.8.2
  - @graphql-mesh/types@0.71.4

## 0.35.3

### Patch Changes

- Updated dependencies [2e9addd80]
  - @graphql-mesh/utils@0.34.3
  - @graphql-mesh/cache-inmemory-lru@0.6.17
  - @graphql-mesh/merger-bare@0.13.40
  - @graphql-mesh/merger-stitching@0.15.42
  - @graphql-mesh/runtime@0.34.3
  - @graphql-mesh/store@0.8.1
  - @graphql-mesh/types@0.71.3

## 0.35.2

### Patch Changes

- Updated dependencies [8c8b304e5]
  - @graphql-mesh/store@0.8.0
  - @graphql-mesh/merger-stitching@0.15.41
  - @graphql-mesh/types@0.71.2
  - @graphql-mesh/cache-inmemory-lru@0.6.16
  - @graphql-mesh/merger-bare@0.13.39
  - @graphql-mesh/runtime@0.34.2
  - @graphql-mesh/utils@0.34.2

## 0.35.1

### Patch Changes

- 7856f92d3: Bump all packages
- Updated dependencies [7856f92d3]
  - @graphql-mesh/cache-inmemory-lru@0.6.15
  - @graphql-mesh/cross-helpers@0.1.2
  - @graphql-mesh/merger-bare@0.13.38
  - @graphql-mesh/merger-stitching@0.15.40
  - @graphql-mesh/runtime@0.34.1
  - @graphql-mesh/store@0.7.8
  - @graphql-mesh/types@0.71.1
  - @graphql-mesh/utils@0.34.1

## 0.35.0

### Minor Changes

- f963b57ce: Improve Logging Experience

### Patch Changes

- Updated dependencies [f963b57ce]
- Updated dependencies [0644f31f2]
- Updated dependencies [331b62637]
- Updated dependencies [331b62637]
- Updated dependencies [331b62637]
- Updated dependencies [331b62637]
  - @graphql-mesh/runtime@0.34.0
  - @graphql-mesh/types@0.71.0
  - @graphql-mesh/utils@0.34.0
  - @graphql-mesh/cache-inmemory-lru@0.6.14
  - @graphql-mesh/merger-bare@0.13.37
  - @graphql-mesh/merger-stitching@0.15.39
  - @graphql-mesh/store@0.7.7

## 0.34.6

### Patch Changes

- Updated dependencies [cf0836a64]
  - @graphql-mesh/cross-helpers@0.1.1
  - @graphql-mesh/store@0.7.6
  - @graphql-mesh/utils@0.33.6
  - @graphql-mesh/merger-stitching@0.15.38
  - @graphql-mesh/types@0.70.6
  - @graphql-mesh/cache-inmemory-lru@0.6.13
  - @graphql-mesh/merger-bare@0.13.36
  - @graphql-mesh/runtime@0.33.15

## 0.34.5

### Patch Changes

- Updated dependencies [b974d9bd0]
  - @graphql-mesh/merger-stitching@0.15.37
  - @graphql-mesh/runtime@0.33.14

## 0.34.4

### Patch Changes

- Updated dependencies [c0387e8ac]
- Updated dependencies [decbe5fbb]
  - @graphql-mesh/runtime@0.33.13
  - @graphql-mesh/store@0.7.5
  - @graphql-mesh/merger-stitching@0.15.36
  - @graphql-mesh/types@0.70.5
  - @graphql-mesh/cache-inmemory-lru@0.6.12
  - @graphql-mesh/merger-bare@0.13.35
  - @graphql-mesh/utils@0.33.5

## 0.34.3

### Patch Changes

- 35a55e841: Bump GraphQL Tools packages
- Updated dependencies [35a55e841]
  - @graphql-mesh/merger-bare@0.13.34
  - @graphql-mesh/merger-stitching@0.15.35
  - @graphql-mesh/runtime@0.33.12
  - @graphql-mesh/store@0.7.4
  - @graphql-mesh/types@0.70.4
  - @graphql-mesh/utils@0.33.4
  - @graphql-mesh/cache-inmemory-lru@0.6.11

## 0.34.2

### Patch Changes

- Updated dependencies [1dbe6b6c3]
  - @graphql-mesh/runtime@0.33.11

## 0.34.1

### Patch Changes

- Updated dependencies [4fa959de3]
  - @graphql-mesh/store@0.7.3
  - @graphql-mesh/merger-stitching@0.15.34
  - @graphql-mesh/types@0.70.3
  - @graphql-mesh/cache-inmemory-lru@0.6.10
  - @graphql-mesh/merger-bare@0.13.33
  - @graphql-mesh/runtime@0.33.10
  - @graphql-mesh/utils@0.33.3

## 0.34.0

### Minor Changes

- 101adc246: Allow custom package prefixes besides @graphql-mesh/\*

## 0.33.5

### Patch Changes

- Updated dependencies [b02f5b008]
  - @graphql-mesh/types@0.70.2
  - @graphql-mesh/cache-inmemory-lru@0.6.9
  - @graphql-mesh/merger-bare@0.13.32
  - @graphql-mesh/merger-stitching@0.15.33
  - @graphql-mesh/runtime@0.33.9
  - @graphql-mesh/store@0.7.2
  - @graphql-mesh/utils@0.33.2

## 0.33.4

### Patch Changes

- 2d5c6c72a: add Git repository link in package.json
- Updated dependencies [2d5c6c72a]
  - @graphql-mesh/cache-inmemory-lru@0.6.8
  - @graphql-mesh/merger-bare@0.13.31
  - @graphql-mesh/merger-stitching@0.15.32
  - @graphql-mesh/runtime@0.33.8
  - @graphql-mesh/store@0.7.1
  - @graphql-mesh/types@0.70.1
  - @graphql-mesh/utils@0.33.1

## 0.33.3

### Patch Changes

- Updated dependencies [d567be7b5]
- Updated dependencies [d567be7b5]
  - @graphql-mesh/types@0.70.0
  - @graphql-mesh/utils@0.33.0
  - @graphql-mesh/store@0.7.0
  - @graphql-mesh/cache-inmemory-lru@0.6.7
  - @graphql-mesh/merger-bare@0.13.30
  - @graphql-mesh/merger-stitching@0.15.31
  - @graphql-mesh/runtime@0.33.7

## 0.33.2

### Patch Changes

- Updated dependencies [f30dba61e]
  - @graphql-mesh/types@0.69.0
  - @graphql-mesh/cache-inmemory-lru@0.6.6
  - @graphql-mesh/merger-bare@0.13.29
  - @graphql-mesh/merger-stitching@0.15.30
  - @graphql-mesh/runtime@0.33.6
  - @graphql-mesh/store@0.6.2
  - @graphql-mesh/utils@0.32.2

## 0.33.1

### Patch Changes

- Updated dependencies [be61de529]
  - @graphql-mesh/types@0.68.3
  - @graphql-mesh/cache-inmemory-lru@0.6.5
  - @graphql-mesh/merger-bare@0.13.28
  - @graphql-mesh/merger-stitching@0.15.29
  - @graphql-mesh/runtime@0.33.5
  - @graphql-mesh/store@0.6.1
  - @graphql-mesh/utils@0.32.1

## 0.33.0

### Minor Changes

- 67fb11706: enhance: improve cross-platform support

### Patch Changes

- Updated dependencies [b1a6df928]
- Updated dependencies [67fb11706]
  - @graphql-mesh/types@0.68.2
  - @graphql-mesh/store@0.6.0
  - @graphql-mesh/utils@0.32.0
  - @graphql-mesh/cache-inmemory-lru@0.6.4
  - @graphql-mesh/merger-bare@0.13.27
  - @graphql-mesh/merger-stitching@0.15.28
  - @graphql-mesh/runtime@0.33.4

## 0.32.0

### Minor Changes

- b2c537c2a: feat - cross-platform support

### Patch Changes

- Updated dependencies [b2c537c2a]
  - @graphql-mesh/store@0.5.0
  - @graphql-mesh/utils@0.31.0
  - @graphql-mesh/cross-helpers@0.1.0
  - @graphql-mesh/merger-stitching@0.15.27
  - @graphql-mesh/types@0.68.1
  - @graphql-mesh/cache-inmemory-lru@0.6.3
  - @graphql-mesh/merger-bare@0.13.26
  - @graphql-mesh/runtime@0.33.3

## 0.31.12

### Patch Changes

- Updated dependencies [6c318b91a]
- Updated dependencies [afdac7faf]
  - @graphql-mesh/types@0.68.0
  - @graphql-mesh/runtime@0.33.2
  - @graphql-mesh/cache-inmemory-lru@0.6.2
  - @graphql-mesh/merger-bare@0.13.25
  - @graphql-mesh/merger-stitching@0.15.26
  - @graphql-mesh/store@0.4.2
  - @graphql-mesh/utils@0.30.2

## 0.31.11

### Patch Changes

- Updated dependencies [4c7b90a87]
  - @graphql-mesh/store@0.4.1
  - @graphql-mesh/merger-stitching@0.15.25
  - @graphql-mesh/types@0.67.1
  - @graphql-mesh/cache-inmemory-lru@0.6.1
  - @graphql-mesh/merger-bare@0.13.24
  - @graphql-mesh/runtime@0.33.1
  - @graphql-mesh/utils@0.30.1

## 0.31.10

### Patch Changes

- 01bac6bb5: fix - align graphql-tools versions
- Updated dependencies [01bac6bb5]
- Updated dependencies [01bac6bb5]
  - @graphql-mesh/cache-inmemory-lru@0.6.0
  - @graphql-mesh/merger-bare@0.13.23
  - @graphql-mesh/merger-stitching@0.15.24
  - @graphql-mesh/runtime@0.33.0
  - @graphql-mesh/store@0.4.0
  - @graphql-mesh/types@0.67.0
  - @graphql-mesh/utils@0.30.0

## 0.31.9

### Patch Changes

- Updated dependencies [268db0462]
  - @graphql-mesh/runtime@0.32.0
  - @graphql-mesh/utils@0.29.0
  - @graphql-mesh/cache-inmemory-lru@0.5.59
  - @graphql-mesh/merger-bare@0.13.22
  - @graphql-mesh/merger-stitching@0.15.23
  - @graphql-mesh/store@0.3.29
  - @graphql-mesh/types@0.66.6

## 0.31.8

### Patch Changes

- Updated dependencies [2ffb1f287]
  - @graphql-mesh/types@0.66.5
  - @graphql-mesh/cache-inmemory-lru@0.5.58
  - @graphql-mesh/merger-bare@0.13.21
  - @graphql-mesh/merger-stitching@0.15.22
  - @graphql-mesh/runtime@0.31.13
  - @graphql-mesh/store@0.3.28
  - @graphql-mesh/utils@0.28.5

## 0.31.7

### Patch Changes

- Updated dependencies [6d2d46480]
- Updated dependencies [634363331]
  - @graphql-mesh/types@0.66.4
  - @graphql-mesh/merger-bare@0.13.20
  - @graphql-mesh/merger-stitching@0.15.21
  - @graphql-mesh/runtime@0.31.12
  - @graphql-mesh/cache-inmemory-lru@0.5.57
  - @graphql-mesh/store@0.3.27
  - @graphql-mesh/utils@0.28.4

## 0.31.6

### Patch Changes

- Updated dependencies [d7fac7dc6]
  - @graphql-mesh/merger-stitching@0.15.20

## 0.31.5

### Patch Changes

- f11d8b9c8: fix: add implicit dependencies
- Updated dependencies [f11d8b9c8]
  - @graphql-mesh/runtime@0.31.11
  - @graphql-mesh/store@0.3.26
  - @graphql-mesh/merger-stitching@0.15.19
  - @graphql-mesh/types@0.66.3
  - @graphql-mesh/cache-inmemory-lru@0.5.56
  - @graphql-mesh/merger-bare@0.13.19
  - @graphql-mesh/utils@0.28.3

## 0.31.4

### Patch Changes

- Updated dependencies [fb876e99c]
  - @graphql-mesh/merger-stitching@0.15.18
  - @graphql-mesh/runtime@0.31.10
  - @graphql-mesh/types@0.66.2
  - @graphql-mesh/utils@0.28.2
  - @graphql-mesh/cache-inmemory-lru@0.5.55
  - @graphql-mesh/merger-bare@0.13.18
  - @graphql-mesh/store@0.3.25

## 0.31.3

### Patch Changes

- 81a9b9f69: fix(config): fix all path elements on Windows

## 0.31.2

### Patch Changes

- b9cb28503: fix(config): fix paths for additional envelop plugins and resolvers on Windows

## 0.31.1

### Patch Changes

- Updated dependencies [98ff961ff]
  - @graphql-mesh/types@0.66.1
  - @graphql-mesh/cache-inmemory-lru@0.5.54
  - @graphql-mesh/merger-bare@0.13.17
  - @graphql-mesh/merger-stitching@0.15.17
  - @graphql-mesh/runtime@0.31.9
  - @graphql-mesh/utils@0.28.1
  - @graphql-mesh/store@0.3.24

## 0.31.0

### Minor Changes

- 6f07de8fe: feat(cli/config): add customization options to CLI

### Patch Changes

- 6f07de8fe: fix: do not import process from env
- b481fbc39: enhance: add tslib to dependencies to reduce bundle size
- Updated dependencies [6f07de8fe]
- Updated dependencies [6f07de8fe]
- Updated dependencies [b481fbc39]
  - @graphql-mesh/types@0.66.0
  - @graphql-mesh/utils@0.28.0
  - @graphql-mesh/runtime@0.31.8
  - @graphql-mesh/cache-inmemory-lru@0.5.53
  - @graphql-mesh/merger-bare@0.13.16
  - @graphql-mesh/merger-stitching@0.15.16
  - @graphql-mesh/store@0.3.23

## 0.30.7

### Patch Changes

- Updated dependencies [21de17a3d]
- Updated dependencies [3f4bb09a9]
  - @graphql-mesh/types@0.65.0
  - @graphql-mesh/utils@0.27.9
  - @graphql-mesh/cache-inmemory-lru@0.5.52
  - @graphql-mesh/merger-bare@0.13.15
  - @graphql-mesh/merger-stitching@0.15.15
  - @graphql-mesh/runtime@0.31.7
  - @graphql-mesh/store@0.3.22

## 0.30.6

### Patch Changes

- Updated dependencies [8b8eb5158]
- Updated dependencies [8b8eb5158]
  - @graphql-mesh/types@0.64.2
  - @graphql-mesh/cache-inmemory-lru@0.5.51
  - @graphql-mesh/merger-bare@0.13.14
  - @graphql-mesh/merger-stitching@0.15.14
  - @graphql-mesh/runtime@0.31.6
  - @graphql-mesh/utils@0.27.8
  - @graphql-mesh/store@0.3.21

## 0.30.5

### Patch Changes

- Updated dependencies [ca6bb5ff3]
  - @graphql-mesh/utils@0.27.7
  - @graphql-mesh/cache-inmemory-lru@0.5.50
  - @graphql-mesh/merger-bare@0.13.13
  - @graphql-mesh/merger-stitching@0.15.13
  - @graphql-mesh/runtime@0.31.5
  - @graphql-mesh/store@0.3.20
  - @graphql-mesh/types@0.64.1

## 0.30.4

### Patch Changes

- Updated dependencies [c84d9e95e]
  - @graphql-mesh/runtime@0.31.4

## 0.30.3

### Patch Changes

- Updated dependencies [08b250e04]
  - @graphql-mesh/types@0.64.0
  - @graphql-mesh/cache-inmemory-lru@0.5.49
  - @graphql-mesh/merger-bare@0.13.12
  - @graphql-mesh/merger-stitching@0.15.12
  - @graphql-mesh/runtime@0.31.3
  - @graphql-mesh/utils@0.27.6
  - @graphql-mesh/store@0.3.19

## 0.30.2

### Patch Changes

- 1815865c3: fix: bump fixed graphql-tools
- Updated dependencies [1815865c3]
  - @graphql-mesh/merger-bare@0.13.11
  - @graphql-mesh/merger-stitching@0.15.11
  - @graphql-mesh/runtime@0.31.2
  - @graphql-mesh/store@0.3.18
  - @graphql-mesh/types@0.63.1
  - @graphql-mesh/utils@0.27.5
  - @graphql-mesh/cache-inmemory-lru@0.5.48

## 0.30.1

### Patch Changes

- f0f2b69a0: fix(config): take correct merger during build
- f0f2b69a0: fix(config): pass importFn to cache constructor
- Updated dependencies [f202f53af]
  - @graphql-mesh/merger-bare@0.13.10
  - @graphql-mesh/merger-stitching@0.15.10
  - @graphql-mesh/runtime@0.31.1

## 0.30.0

### Minor Changes

- b6eca9baa: feat(core): Envelop integration

### Patch Changes

- Updated dependencies [b6eca9baa]
- Updated dependencies [b6eca9baa]
  - @graphql-mesh/types@0.63.0
  - @graphql-mesh/runtime@0.31.0
  - @graphql-mesh/cache-inmemory-lru@0.5.47
  - @graphql-mesh/merger-bare@0.13.9
  - @graphql-mesh/merger-stitching@0.15.9
  - @graphql-mesh/utils@0.27.4
  - @graphql-mesh/store@0.3.17

## 0.29.5

### Patch Changes

- Updated dependencies [0d43ecf19]
  - @graphql-mesh/runtime@0.30.4
  - @graphql-mesh/types@0.62.2
  - @graphql-mesh/cache-inmemory-lru@0.5.46
  - @graphql-mesh/merger-bare@0.13.8
  - @graphql-mesh/merger-stitching@0.15.8
  - @graphql-mesh/utils@0.27.3
  - @graphql-mesh/store@0.3.16

## 0.29.4

### Patch Changes

- Updated dependencies [3272bb516]
  - @graphql-mesh/runtime@0.30.3

## 0.29.3

### Patch Changes

- Updated dependencies [c71b29004]
- Updated dependencies [447bc3697]
  - @graphql-mesh/utils@0.27.2
  - @graphql-mesh/types@0.62.1
  - @graphql-mesh/cache-inmemory-lru@0.5.45
  - @graphql-mesh/merger-bare@0.13.7
  - @graphql-mesh/merger-stitching@0.15.7
  - @graphql-mesh/runtime@0.30.2
  - @graphql-mesh/store@0.3.15

## 0.29.2

### Patch Changes

- Updated dependencies [240ec7b38]
- Updated dependencies [fcbd12a35]
- Updated dependencies [fcbd12a35]
  - @graphql-mesh/types@0.62.0
  - @graphql-mesh/utils@0.27.1
  - @graphql-mesh/runtime@0.30.1
  - @graphql-mesh/cache-inmemory-lru@0.5.44
  - @graphql-mesh/merger-bare@0.13.6
  - @graphql-mesh/merger-stitching@0.15.6
  - @graphql-mesh/store@0.3.14

## 0.29.1

### Patch Changes

- Updated dependencies [900a01355]
- Updated dependencies [900a01355]
  - @graphql-mesh/utils@0.27.0
  - @graphql-mesh/runtime@0.30.0
  - @graphql-mesh/cache-inmemory-lru@0.5.43
  - @graphql-mesh/merger-bare@0.13.5
  - @graphql-mesh/merger-stitching@0.15.5
  - @graphql-mesh/store@0.3.13

## 0.29.0

### Minor Changes

- 66ca1a366: enhance(config): use print/parse for additionalTypeDefs in artifacts

### Patch Changes

- Updated dependencies [66ca1a366]
  - @graphql-mesh/types@0.61.0
  - @graphql-mesh/cache-inmemory-lru@0.5.42
  - @graphql-mesh/merger-bare@0.13.4
  - @graphql-mesh/merger-stitching@0.15.4
  - @graphql-mesh/runtime@0.29.3
  - @graphql-mesh/utils@0.26.4
  - @graphql-mesh/store@0.3.12

## 0.28.1

### Patch Changes

- Updated dependencies [a79268b3a]
- Updated dependencies [a79268b3a]
  - @graphql-mesh/types@0.60.0
  - @graphql-mesh/cache-inmemory-lru@0.5.41
  - @graphql-mesh/merger-bare@0.13.3
  - @graphql-mesh/merger-stitching@0.15.3
  - @graphql-mesh/runtime@0.29.2
  - @graphql-mesh/utils@0.26.3
  - @graphql-mesh/store@0.3.11

## 0.28.0

### Minor Changes

- 020431bdc: feat(cli): built-in typescript support

### Patch Changes

- Updated dependencies [020431bdc]
- Updated dependencies [020431bdc]
- Updated dependencies [020431bdc]
  - @graphql-mesh/types@0.59.0
  - @graphql-mesh/cache-inmemory-lru@0.5.40
  - @graphql-mesh/merger-bare@0.13.2
  - @graphql-mesh/merger-stitching@0.15.2
  - @graphql-mesh/runtime@0.29.1
  - @graphql-mesh/utils@0.26.2
  - @graphql-mesh/store@0.3.10

## 0.27.5

### Patch Changes

- Updated dependencies [113091148]
- Updated dependencies [6bb4cf673]
- Updated dependencies [6601a949e]
- Updated dependencies [6601a949e]
  - @graphql-mesh/utils@0.26.1
  - @graphql-mesh/types@0.58.0
  - @graphql-mesh/runtime@0.29.0
  - @graphql-mesh/cache-inmemory-lru@0.5.39
  - @graphql-mesh/merger-bare@0.13.1
  - @graphql-mesh/merger-stitching@0.15.1
  - @graphql-mesh/store@0.3.9

## 0.27.4

### Patch Changes

- Updated dependencies [1ab0aebbc]
- Updated dependencies [f60bcb083]
- Updated dependencies [56e2257fa]
- Updated dependencies [56e2257fa]
  - @graphql-mesh/types@0.57.2
  - @graphql-mesh/merger-bare@0.13.0
  - @graphql-mesh/merger-stitching@0.15.0
  - @graphql-mesh/runtime@0.28.0
  - @graphql-mesh/utils@0.26.0
  - @graphql-mesh/cache-inmemory-lru@0.5.38
  - @graphql-mesh/store@0.3.8

## 0.27.3

### Patch Changes

- Updated dependencies [2b876f2b8]
  - @graphql-mesh/utils@0.25.0
  - @graphql-mesh/cache-inmemory-lru@0.5.37
  - @graphql-mesh/merger-bare@0.12.9
  - @graphql-mesh/merger-stitching@0.14.11
  - @graphql-mesh/runtime@0.27.1
  - @graphql-mesh/store@0.3.7

## 0.27.2

### Patch Changes

- Updated dependencies [d907351c5]
- Updated dependencies [80eb8e92b]
  - @graphql-mesh/types@0.57.1
  - @graphql-mesh/utils@0.24.2
  - @graphql-mesh/runtime@0.27.0
  - @graphql-mesh/cache-inmemory-lru@0.5.36
  - @graphql-mesh/merger-bare@0.12.8
  - @graphql-mesh/merger-stitching@0.14.10
  - @graphql-mesh/store@0.3.6

## 0.27.1

### Patch Changes

- Updated dependencies [26d685f2a]
  - @graphql-mesh/utils@0.24.1
  - @graphql-mesh/cache-inmemory-lru@0.5.35
  - @graphql-mesh/merger-bare@0.12.7
  - @graphql-mesh/merger-stitching@0.14.9
  - @graphql-mesh/runtime@0.26.10
  - @graphql-mesh/store@0.3.5

## 0.27.0

### Minor Changes

- cfca98d34: feat(utils): drop graphql-subscriptions and use events for PubSub Impl

### Patch Changes

- Updated dependencies [cfca98d34]
  - @graphql-mesh/types@0.57.0
  - @graphql-mesh/utils@0.24.0
  - @graphql-mesh/cache-inmemory-lru@0.5.34
  - @graphql-mesh/merger-bare@0.12.6
  - @graphql-mesh/merger-stitching@0.14.8
  - @graphql-mesh/runtime@0.26.9
  - @graphql-mesh/store@0.3.4

## 0.26.3

### Patch Changes

- Updated dependencies [5666484d6]
  - @graphql-mesh/utils@0.23.0
  - @graphql-mesh/cache-inmemory-lru@0.5.33
  - @graphql-mesh/merger-bare@0.12.5
  - @graphql-mesh/merger-stitching@0.14.7
  - @graphql-mesh/runtime@0.26.8
  - @graphql-mesh/store@0.3.3

## 0.26.2

### Patch Changes

- Updated dependencies [6c216c309]
  - @graphql-mesh/utils@0.22.2
  - @graphql-mesh/cache-inmemory-lru@0.5.32
  - @graphql-mesh/merger-bare@0.12.4
  - @graphql-mesh/merger-stitching@0.14.6
  - @graphql-mesh/runtime@0.26.7
  - @graphql-mesh/store@0.3.2

## 0.26.1

### Patch Changes

- Updated dependencies [c22eb1b5e]
  - @graphql-mesh/utils@0.22.1
  - @graphql-mesh/cache-inmemory-lru@0.5.31
  - @graphql-mesh/merger-bare@0.12.3
  - @graphql-mesh/merger-stitching@0.14.5
  - @graphql-mesh/runtime@0.26.6
  - @graphql-mesh/store@0.3.1

## 0.26.0

### Minor Changes

- ec0d1d639: enhance: avoid sync require but collect import sync

### Patch Changes

- 1cc0acb9a: fix: normalize imported modules
- Updated dependencies [ec0d1d639]
- Updated dependencies [ec0d1d639]
- Updated dependencies [1cc0acb9a]
  - @graphql-mesh/store@0.3.0
  - @graphql-mesh/types@0.56.0
  - @graphql-mesh/utils@0.22.0
  - @graphql-mesh/merger-stitching@0.14.4
  - @graphql-mesh/cache-inmemory-lru@0.5.30
  - @graphql-mesh/merger-bare@0.12.2
  - @graphql-mesh/runtime@0.26.5

## 0.25.5

### Patch Changes

- Updated dependencies [3bded2bad]
  - @graphql-mesh/runtime@0.26.4

## 0.25.4

### Patch Changes

- Updated dependencies [1b332487c]
  - @graphql-mesh/types@0.55.0
  - @graphql-mesh/cache-inmemory-lru@0.5.29
  - @graphql-mesh/merger-bare@0.12.1
  - @graphql-mesh/merger-stitching@0.14.3
  - @graphql-mesh/runtime@0.26.3
  - @graphql-mesh/utils@0.21.1
  - @graphql-mesh/store@0.2.3

## 0.25.3

### Patch Changes

- Updated dependencies [875d0e48d]
  - @graphql-mesh/merger-bare@0.12.0
  - @graphql-mesh/utils@0.21.0
  - @graphql-mesh/cache-inmemory-lru@0.5.28
  - @graphql-mesh/merger-stitching@0.14.2
  - @graphql-mesh/runtime@0.26.2
  - @graphql-mesh/store@0.2.2

## 0.25.2

### Patch Changes

- Updated dependencies [761b16ed9]
  - @graphql-mesh/types@0.54.1
  - @graphql-mesh/cache-inmemory-lru@0.5.27
  - @graphql-mesh/merger-bare@0.11.1
  - @graphql-mesh/merger-stitching@0.14.1
  - @graphql-mesh/runtime@0.26.1
  - @graphql-mesh/utils@0.20.1
  - @graphql-mesh/store@0.2.1

## 0.25.1

### Patch Changes

- Updated dependencies [0f476c201]
  - @graphql-mesh/runtime@0.26.0

## 0.25.0

### Minor Changes

- 09f81dd74: GraphQL v16 compatibility
- 09f81dd74: GraphQL v16 compability

### Patch Changes

- Updated dependencies [09f81dd74]
- Updated dependencies [267573a16]
- Updated dependencies [09f81dd74]
  - @graphql-mesh/merger-bare@0.11.0
  - @graphql-mesh/merger-stitching@0.14.0
  - @graphql-mesh/runtime@0.25.0
  - @graphql-mesh/store@0.2.0
  - @graphql-mesh/types@0.54.0
  - @graphql-mesh/utils@0.20.0
  - @graphql-mesh/cache-inmemory-lru@0.5.26

## 0.24.4

### Patch Changes

- Updated dependencies [0dc08e5cc]
  - @graphql-mesh/utils@0.19.0
  - @graphql-mesh/cache-inmemory-lru@0.5.25
  - @graphql-mesh/merger-bare@0.10.2
  - @graphql-mesh/merger-stitching@0.13.2
  - @graphql-mesh/runtime@0.24.1
  - @graphql-mesh/store@0.1.19

## 0.24.3

### Patch Changes

- Updated dependencies [eb3f68e4d]
  - @graphql-mesh/runtime@0.24.0

## 0.24.2

### Patch Changes

- f04d44327: fix(config): fix build

## 0.24.1

### Patch Changes

- 3a90e217e: Use bracket notation for handlers + transforms
- Updated dependencies [6f57be0c1]
  - @graphql-mesh/types@0.53.0
  - @graphql-mesh/cache-inmemory-lru@0.5.24
  - @graphql-mesh/merger-bare@0.10.1
  - @graphql-mesh/merger-stitching@0.13.1
  - @graphql-mesh/runtime@0.23.1
  - @graphql-mesh/utils@0.18.1
  - @graphql-mesh/store@0.1.18

## 0.24.0

### Minor Changes

- 4ec7a14ba: enhance: memoize parse/print document node

### Patch Changes

- Updated dependencies [4ec7a14ba]
- Updated dependencies [811960cdc]
- Updated dependencies [6f5ffe766]
  - @graphql-mesh/runtime@0.23.0
  - @graphql-mesh/utils@0.18.0
  - @graphql-mesh/merger-bare@0.10.0
  - @graphql-mesh/merger-stitching@0.13.0
  - @graphql-mesh/types@0.52.0
  - @graphql-mesh/cache-inmemory-lru@0.5.23
  - @graphql-mesh/store@0.1.17

## 0.23.8

### Patch Changes

- Updated dependencies [256abf5f7]
  - @graphql-mesh/runtime@0.22.0
  - @graphql-mesh/types@0.51.0
  - @graphql-mesh/cache-inmemory-lru@0.5.22
  - @graphql-mesh/merger-bare@0.9.27
  - @graphql-mesh/merger-stitching@0.12.7
  - @graphql-mesh/utils@0.17.2
  - @graphql-mesh/store@0.1.16

## 0.23.7

### Patch Changes

- Updated dependencies [8c9b709ae]
  - @graphql-mesh/types@0.50.0
  - @graphql-mesh/cache-inmemory-lru@0.5.21
  - @graphql-mesh/merger-bare@0.9.26
  - @graphql-mesh/merger-stitching@0.12.6
  - @graphql-mesh/runtime@0.21.2
  - @graphql-mesh/utils@0.17.1
  - @graphql-mesh/store@0.1.15

## 0.23.6

### Patch Changes

- Updated dependencies [7bd145769]
  - @graphql-mesh/utils@0.17.0
  - @graphql-mesh/cache-inmemory-lru@0.5.20
  - @graphql-mesh/merger-bare@0.9.25
  - @graphql-mesh/merger-stitching@0.12.5
  - @graphql-mesh/runtime@0.21.1
  - @graphql-mesh/store@0.1.14

## 0.23.5

### Patch Changes

- Updated dependencies [472c5887b]
- Updated dependencies [4263ed47e]
  - @graphql-mesh/utils@0.16.3
  - @graphql-mesh/runtime@0.21.0
  - @graphql-mesh/cache-inmemory-lru@0.5.19
  - @graphql-mesh/merger-bare@0.9.24
  - @graphql-mesh/merger-stitching@0.12.4
  - @graphql-mesh/store@0.1.13

## 0.23.4

### Patch Changes

- Updated dependencies [6ce43ddac]
  - @graphql-mesh/types@0.49.0
  - @graphql-mesh/cache-inmemory-lru@0.5.18
  - @graphql-mesh/merger-bare@0.9.23
  - @graphql-mesh/merger-stitching@0.12.3
  - @graphql-mesh/runtime@0.20.2
  - @graphql-mesh/utils@0.16.2
  - @graphql-mesh/store@0.1.12

## 0.23.3

### Patch Changes

- Updated dependencies [46a4f7b73]
- Updated dependencies [aa804d043]
- Updated dependencies [67552c8f8]
  - @graphql-mesh/utils@0.16.1
  - @graphql-mesh/types@0.48.0
  - @graphql-mesh/cache-inmemory-lru@0.5.17
  - @graphql-mesh/merger-bare@0.9.22
  - @graphql-mesh/merger-stitching@0.12.2
  - @graphql-mesh/runtime@0.20.1
  - @graphql-mesh/store@0.1.11

## 0.23.2

### Patch Changes

- Updated dependencies [1ac321346]
  - @graphql-mesh/merger-stitching@0.12.1

## 0.23.1

### Patch Changes

- Updated dependencies [f63907c73]
  - @graphql-mesh/merger-stitching@0.12.0

## 0.23.0

### Minor Changes

- 9eff8a396: enhance(logging): ability to filter debug messages

### Patch Changes

- Updated dependencies [9eff8a396]
  - @graphql-mesh/runtime@0.20.0
  - @graphql-mesh/types@0.47.0
  - @graphql-mesh/utils@0.16.0
  - @graphql-mesh/cache-inmemory-lru@0.5.16
  - @graphql-mesh/merger-bare@0.9.21
  - @graphql-mesh/merger-stitching@0.11.1
  - @graphql-mesh/store@0.1.10

## 0.22.0

### Minor Changes

- f4f30741d: enhance(config): use bare merger if there is only one source
- f4f30741d: enhance(artifacts): no more execute additional resolvers during build

### Patch Changes

- Updated dependencies [f4f30741d]
- Updated dependencies [f4f30741d]
  - @graphql-mesh/merger-stitching@0.11.0
  - @graphql-mesh/utils@0.15.0
  - @graphql-mesh/cache-inmemory-lru@0.5.15
  - @graphql-mesh/merger-bare@0.9.20
  - @graphql-mesh/runtime@0.19.1
  - @graphql-mesh/store@0.1.9

## 0.21.0

### Minor Changes

- 4545fe72d: Some improvements on additional resolvers;
  - Now you can point to the nested fields in `keyArgs`; e.g. `keysArg: "where.ids"`
  - You don't need `returnType` for abstract types anymore, because it's inferred from the type of
    `targetFieldName`.

- 06d688e70: feat(config): new skipSSLValidation configuration field that disabled SSL check on HTTP
  requests

### Patch Changes

- Updated dependencies [4545fe72d]
- Updated dependencies [d189b4034]
- Updated dependencies [f23820ed0]
- Updated dependencies [06d688e70]
  - @graphql-mesh/runtime@0.19.0
  - @graphql-mesh/types@0.46.0
  - @graphql-mesh/utils@0.14.0
  - @graphql-mesh/cache-inmemory-lru@0.5.14
  - @graphql-mesh/merger-stitching@0.10.8
  - @graphql-mesh/store@0.1.8

## 0.20.1

### Patch Changes

- fc51c574d: Dependency updates
- Updated dependencies [fc51c574d]
  - @graphql-mesh/cache-inmemory-lru@0.5.13
  - @graphql-mesh/merger-stitching@0.10.7
  - @graphql-mesh/runtime@0.18.7
  - @graphql-mesh/store@0.1.7
  - @graphql-mesh/types@0.45.2
  - @graphql-mesh/utils@0.13.7

## 0.20.0

### Minor Changes

- 3ddf29c8e: enhance(config/cli): breaking change by moving findAndParseConfig to cli package and
  remove parseConfig

## 0.19.8

### Patch Changes

- Updated dependencies [1c2667489]
  - @graphql-mesh/types@0.45.1
  - @graphql-mesh/cache-inmemory-lru@0.5.12
  - @graphql-mesh/merger-stitching@0.10.6
  - @graphql-mesh/runtime@0.18.6
  - @graphql-mesh/utils@0.13.6
  - @graphql-mesh/store@0.1.6

## 0.19.7

### Patch Changes

- Updated dependencies [7080a2f1d]
  - @graphql-mesh/utils@0.13.5
  - @graphql-mesh/cache-inmemory-lru@0.5.11
  - @graphql-mesh/merger-stitching@0.10.5
  - @graphql-mesh/runtime@0.18.5
  - @graphql-mesh/store@0.1.5

## 0.19.6

### Patch Changes

- 0c97b4b75: fix(config): Yarn PnP Support
- Updated dependencies [6266d1774]
- Updated dependencies [94606e7b9]
- Updated dependencies [cb70939cc]
- Updated dependencies [2b8dae1cb]
- Updated dependencies [0c97b4b75]
  - @graphql-mesh/types@0.45.0
  - @graphql-mesh/merger-stitching@0.10.4
  - @graphql-mesh/runtime@0.18.4
  - @graphql-mesh/utils@0.13.4
  - @graphql-mesh/cache-inmemory-lru@0.5.10
  - @graphql-mesh/store@0.1.4

## 0.19.5

### Patch Changes

- Updated dependencies [25d10cc23]
  - @graphql-mesh/types@0.44.2
  - @graphql-mesh/cache-inmemory-lru@0.5.9
  - @graphql-mesh/merger-stitching@0.10.3
  - @graphql-mesh/runtime@0.18.3
  - @graphql-mesh/utils@0.13.3
  - @graphql-mesh/store@0.1.3

## 0.19.4

### Patch Changes

- Updated dependencies [49c8ceb38]
  - @graphql-mesh/merger-stitching@0.10.2
  - @graphql-mesh/runtime@0.18.2
  - @graphql-mesh/types@0.44.1
  - @graphql-mesh/utils@0.13.2
  - @graphql-mesh/cache-inmemory-lru@0.5.8
  - @graphql-mesh/store@0.1.2

## 0.19.3

### Patch Changes

- Updated dependencies [1ee417e3d]
  - @graphql-mesh/types@0.44.0
  - @graphql-mesh/cache-inmemory-lru@0.5.7
  - @graphql-mesh/merger-stitching@0.10.1
  - @graphql-mesh/runtime@0.18.1
  - @graphql-mesh/utils@0.13.1
  - @graphql-mesh/store@0.1.1

## 0.19.2

### Patch Changes

- e42206753: fix(config): update redis configuration

## 0.19.1

### Patch Changes

- a5f086a58: fix(config): fix type issues on earlier Node versions

## 0.19.0

### Minor Changes

- e5fdcfdcc: fix(config): do not ignore additional resolvers while building artifacts

### Patch Changes

- Updated dependencies [e5fdcfdcc]
  - @graphql-mesh/runtime@0.18.0

## 0.18.0

### Minor Changes

- 885ea439a: New MeshStore approach

### Patch Changes

- Updated dependencies [885ea439a]
- Updated dependencies [d8051f87d]
- Updated dependencies [885ea439a]
- Updated dependencies [d8051f87d]
  - @graphql-mesh/store@0.1.0
  - @graphql-mesh/types@0.43.0
  - @graphql-mesh/utils@0.13.0
  - @graphql-mesh/merger-stitching@0.10.0
  - @graphql-mesh/cache-inmemory-lru@0.5.6
  - @graphql-mesh/runtime@0.17.1

## 0.17.0

### Minor Changes

- 01cf89298: feat(runtime/config): enable Type Merging

### Patch Changes

- Updated dependencies [01cf89298]
  - @graphql-mesh/runtime@0.17.0

## 0.16.6

### Patch Changes

- Updated dependencies [bdb58dfec]
  - @graphql-mesh/utils@0.12.0
  - @graphql-mesh/merger-stitching@0.9.8
  - @graphql-mesh/runtime@0.16.6

## 0.16.5

### Patch Changes

- Updated dependencies [7d0e33660]
  - @graphql-mesh/utils@0.11.4
  - @graphql-mesh/merger-stitching@0.9.7
  - @graphql-mesh/runtime@0.16.5

## 0.16.4

### Patch Changes

- Updated dependencies [cfb517b3d]
  - @graphql-mesh/types@0.42.0
  - @graphql-mesh/cache-inmemory-lru@0.5.5
  - @graphql-mesh/merger-stitching@0.9.6
  - @graphql-mesh/runtime@0.16.4

## 0.16.3

### Patch Changes

- Updated dependencies [3c4c51100]
  - @graphql-mesh/merger-stitching@0.9.5
  - @graphql-mesh/runtime@0.16.3
  - @graphql-mesh/utils@0.11.3

## 0.16.2

### Patch Changes

- e6acdbd7d: enhance(runtime): do not compose unnecessary resolvers
- Updated dependencies [e6acdbd7d]
  - @graphql-mesh/merger-stitching@0.9.4
  - @graphql-mesh/runtime@0.16.2
  - @graphql-mesh/types@0.41.1
  - @graphql-mesh/utils@0.11.2
  - @graphql-mesh/cache-inmemory-lru@0.5.4

## 0.16.1

### Patch Changes

- Updated dependencies [69c89666d]
  - @graphql-mesh/utils@0.11.1
  - @graphql-mesh/merger-stitching@0.9.3
  - @graphql-mesh/runtime@0.16.1

## 0.16.0

### Minor Changes

- 214b7a23c: feat(runtime): Type Merging support

### Patch Changes

- Updated dependencies [214b7a23c]
  - @graphql-mesh/runtime@0.16.0
  - @graphql-mesh/types@0.41.0
  - @graphql-mesh/cache-inmemory-lru@0.5.3
  - @graphql-mesh/merger-stitching@0.9.2

## 0.15.7

### Patch Changes

- Updated dependencies [1f4655ee6]
  - @graphql-mesh/runtime@0.15.0

## 0.15.6

### Patch Changes

- Updated dependencies [0d2f7bfcd]
  - @graphql-mesh/types@0.40.0
  - @graphql-mesh/cache-inmemory-lru@0.5.2
  - @graphql-mesh/merger-stitching@0.9.1
  - @graphql-mesh/runtime@0.14.1

## 0.15.5

### Patch Changes

- Updated dependencies [1caa8ffd3]
  - @graphql-mesh/merger-stitching@0.9.0
  - @graphql-mesh/runtime@0.14.0
  - @graphql-mesh/utils@0.11.0

## 0.15.4

### Patch Changes

- Updated dependencies [6c90e0e39]
  - @graphql-mesh/types@0.39.0
  - @graphql-mesh/cache-inmemory-lru@0.5.1
  - @graphql-mesh/merger-stitching@0.8.1
  - @graphql-mesh/runtime@0.13.4

## 0.15.3

### Patch Changes

- Updated dependencies [346fe9c61]
- Updated dependencies [f89497389]
  - @graphql-mesh/cache-inmemory-lru@0.5.0
  - @graphql-mesh/merger-stitching@0.8.0
  - @graphql-mesh/types@0.38.0
  - @graphql-mesh/utils@0.10.0
  - @graphql-mesh/runtime@0.13.3

## 0.15.2

### Patch Changes

- Updated dependencies [4b57f7496]
- Updated dependencies [4b57f7496]
  - @graphql-mesh/types@0.37.0
  - @graphql-mesh/cache-inmemory-lru@0.4.53
  - @graphql-mesh/merger-stitching@0.7.37
  - @graphql-mesh/runtime@0.13.2

## 0.15.1

### Patch Changes

- b77148a04: fix(npm-publish): bump all versions to publish again
- Updated dependencies [b77148a04]
  - @graphql-mesh/cache-inmemory-lru@0.4.52
  - @graphql-mesh/merger-stitching@0.7.36
  - @graphql-mesh/runtime@0.13.1
  - @graphql-mesh/types@0.36.1
  - @graphql-mesh/utils@0.9.2

## 0.15.0

### Minor Changes

- 634a8a134: feat(config): introduce introspection cache

### Patch Changes

- Updated dependencies [634a8a134]
- Updated dependencies [6b8b23a4e]
- Updated dependencies [2c3312f1a]
- Updated dependencies [d12c7d978]
  - @graphql-mesh/runtime@0.13.0
  - @graphql-mesh/types@0.36.0
  - @graphql-mesh/utils@0.9.1
  - @graphql-mesh/cache-inmemory-lru@0.4.51
  - @graphql-mesh/merger-stitching@0.7.35

## 0.14.3

### Patch Changes

- Updated dependencies [0b175305a]
  - @graphql-mesh/runtime@0.12.0

## 0.14.2

### Patch Changes

- 939f9beb5: fix(config): move Object.keys fix outside of source code

## 0.14.1

### Patch Changes

- 191a663a: enhance(config): no need to load stitching merger lazily
- Updated dependencies [191a663a]
  - @graphql-mesh/types@0.35.1
  - @graphql-mesh/cache-inmemory-lru@0.4.50
  - @graphql-mesh/merger-stitching@0.7.34
  - @graphql-mesh/runtime@0.11.9

## 0.14.0

### Minor Changes

- b9ca0c30: Make Transforms and Handlers base-dir aware

### Patch Changes

- Updated dependencies [b9ca0c30]
  - @graphql-mesh/types@0.35.0
  - @graphql-mesh/utils@0.9.0
  - @graphql-mesh/cache-inmemory-lru@0.4.49
  - @graphql-mesh/merger-stitching@0.7.33
  - @graphql-mesh/runtime@0.11.8

## 0.13.7

### Patch Changes

- Updated dependencies [cf58cd5c]
  - @graphql-mesh/runtime@0.11.7

## 0.13.6

### Patch Changes

- Updated dependencies [ec89a923]
- Updated dependencies [ec89a923]
  - @graphql-mesh/utils@0.8.8
  - @graphql-mesh/runtime@0.11.6
  - @graphql-mesh/merger-stitching@0.7.32

## 0.13.5

### Patch Changes

- Updated dependencies [55327fd6]
  - @graphql-mesh/types@0.34.1
  - @graphql-mesh/cache-inmemory-lru@0.4.48
  - @graphql-mesh/merger-stitching@0.7.31
  - @graphql-mesh/runtime@0.11.5

## 0.13.4

### Patch Changes

- Updated dependencies [76051dd7]
  - @graphql-mesh/types@0.34.0
  - @graphql-mesh/cache-inmemory-lru@0.4.47
  - @graphql-mesh/merger-stitching@0.7.30
  - @graphql-mesh/runtime@0.11.4

## 0.13.3

### Patch Changes

- Updated dependencies [646d6bdb]
  - @graphql-mesh/types@0.33.0
  - @graphql-mesh/cache-inmemory-lru@0.4.46
  - @graphql-mesh/merger-stitching@0.7.29
  - @graphql-mesh/runtime@0.11.3

## 0.13.2

### Patch Changes

- Updated dependencies [68d6b117]
  - @graphql-mesh/types@0.32.0
  - @graphql-mesh/cache-inmemory-lru@0.4.45
  - @graphql-mesh/merger-stitching@0.7.28
  - @graphql-mesh/runtime@0.11.2

## 0.13.1

### Patch Changes

- Updated dependencies [212f2d66]
  - @graphql-mesh/types@0.31.1
  - @graphql-mesh/cache-inmemory-lru@0.4.44
  - @graphql-mesh/merger-stitching@0.7.27
  - @graphql-mesh/runtime@0.11.1

## 0.13.0

### Minor Changes

- 77327988: feat(runtime): Live Queries Support

### Patch Changes

- Updated dependencies [77327988]
  - @graphql-mesh/runtime@0.11.0
  - @graphql-mesh/types@0.31.0
  - @graphql-mesh/cache-inmemory-lru@0.4.43
  - @graphql-mesh/merger-stitching@0.7.26

## 0.12.6

### Patch Changes

- Updated dependencies [48f38a4a]
  - @graphql-mesh/types@0.30.1
  - @graphql-mesh/cache-inmemory-lru@0.4.42
  - @graphql-mesh/merger-stitching@0.7.25
  - @graphql-mesh/runtime@0.10.26

## 0.12.5

### Patch Changes

- Updated dependencies [938cca26]
  - @graphql-mesh/types@0.30.0
  - @graphql-mesh/cache-inmemory-lru@0.4.41
  - @graphql-mesh/merger-stitching@0.7.24
  - @graphql-mesh/runtime@0.10.25

## 0.12.4

### Patch Changes

- Updated dependencies [8ef29de1]
  - @graphql-mesh/types@0.29.4
  - @graphql-mesh/cache-inmemory-lru@0.4.40
  - @graphql-mesh/merger-stitching@0.7.23
  - @graphql-mesh/runtime@0.10.24

## 0.12.3

### Patch Changes

- Updated dependencies [a02d86c3]
- Updated dependencies [a02d86c3]
- Updated dependencies [a02d86c3]
  - @graphql-mesh/types@0.29.3
  - @graphql-mesh/runtime@0.10.23
  - @graphql-mesh/cache-inmemory-lru@0.4.39
  - @graphql-mesh/merger-stitching@0.7.22

## 0.12.2

### Patch Changes

- Updated dependencies [69d2198d]
  - @graphql-mesh/utils@0.8.7
  - @graphql-mesh/merger-stitching@0.7.21
  - @graphql-mesh/runtime@0.10.22

## 0.12.1

### Patch Changes

- Updated dependencies [bf6c517d]
  - @graphql-mesh/runtime@0.10.21

## 0.12.0

### Minor Changes

- 63e12ef3: Better config validations, allow to set --dir in cli for base path

## 0.11.20

### Patch Changes

- Updated dependencies [8e8848e1]
  - @graphql-mesh/types@0.29.2
  - @graphql-mesh/cache-inmemory-lru@0.4.38
  - @graphql-mesh/merger-stitching@0.7.20
  - @graphql-mesh/runtime@0.10.20

## 0.11.19

### Patch Changes

- Updated dependencies [7e970f09]
  - @graphql-mesh/utils@0.8.6
  - @graphql-mesh/merger-stitching@0.7.19
  - @graphql-mesh/runtime@0.10.19

## 0.11.18

### Patch Changes

- Updated dependencies [e8994875]
  - @graphql-mesh/types@0.29.1
  - @graphql-mesh/cache-inmemory-lru@0.4.37
  - @graphql-mesh/merger-stitching@0.7.18
  - @graphql-mesh/runtime@0.10.18

## 0.11.17

### Patch Changes

- Updated dependencies [8d345721]
  - @graphql-mesh/utils@0.8.5
  - @graphql-mesh/merger-stitching@0.7.17
  - @graphql-mesh/runtime@0.10.17

## 0.11.16

### Patch Changes

- Updated dependencies [c767df01]
- Updated dependencies [183cfa96]
- Updated dependencies [b3d7ecbf]
  - @graphql-mesh/runtime@0.10.16
  - @graphql-mesh/types@0.29.0
  - @graphql-mesh/utils@0.8.4
  - @graphql-mesh/cache-inmemory-lru@0.4.36
  - @graphql-mesh/merger-stitching@0.7.16

## 0.11.15

### Patch Changes

- Updated dependencies [a22fc6f3]
  - @graphql-mesh/types@0.28.0
  - @graphql-mesh/cache-inmemory-lru@0.4.35
  - @graphql-mesh/merger-stitching@0.7.15
  - @graphql-mesh/runtime@0.10.15

## 0.11.14

### Patch Changes

- Updated dependencies [c1de3e43]
  - @graphql-mesh/types@0.27.0
  - @graphql-mesh/cache-inmemory-lru@0.4.34
  - @graphql-mesh/merger-stitching@0.7.14
  - @graphql-mesh/runtime@0.10.14

## 0.11.13

### Patch Changes

- Updated dependencies [75f6dff9]
- Updated dependencies [c4f207a7]
  - @graphql-mesh/types@0.26.0
  - @graphql-mesh/cache-inmemory-lru@0.4.33
  - @graphql-mesh/merger-stitching@0.7.13
  - @graphql-mesh/runtime@0.10.13

## 0.11.12

### Patch Changes

- Updated dependencies [0df817d0]
  - @graphql-mesh/types@0.25.0
  - @graphql-mesh/cache-inmemory-lru@0.4.32
  - @graphql-mesh/merger-stitching@0.7.12
  - @graphql-mesh/runtime@0.10.12

## 0.11.11

### Patch Changes

- 08c2966e: chore(config): update ajv
- Updated dependencies [08c2966e]
  - @graphql-mesh/utils@0.8.3
  - @graphql-mesh/merger-stitching@0.7.11
  - @graphql-mesh/runtime@0.10.11

## 0.11.10

### Patch Changes

- Updated dependencies [b6262481]
  - @graphql-mesh/types@0.24.0
  - @graphql-mesh/cache-inmemory-lru@0.4.31
  - @graphql-mesh/merger-stitching@0.7.10
  - @graphql-mesh/runtime@0.10.10

## 0.11.9

### Patch Changes

- Updated dependencies [e5b38574]
  - @graphql-mesh/types@0.23.3
  - @graphql-mesh/cache-inmemory-lru@0.4.30
  - @graphql-mesh/merger-stitching@0.7.9
  - @graphql-mesh/runtime@0.10.9

## 0.11.8

### Patch Changes

- Updated dependencies [c85a54eb]
  - @graphql-mesh/utils@0.8.2
  - @graphql-mesh/merger-stitching@0.7.8
  - @graphql-mesh/runtime@0.10.8

## 0.11.7

### Patch Changes

- Updated dependencies [c614e796]
  - @graphql-mesh/types@0.23.2
  - @graphql-mesh/cache-inmemory-lru@0.4.29
  - @graphql-mesh/merger-stitching@0.7.7
  - @graphql-mesh/runtime@0.10.7

## 0.11.6

### Patch Changes

- Updated dependencies [59d77fb8]
  - @graphql-mesh/types@0.23.1
  - @graphql-mesh/cache-inmemory-lru@0.4.28
  - @graphql-mesh/merger-stitching@0.7.6
  - @graphql-mesh/runtime@0.10.6

## 0.11.5

### Patch Changes

- 0129bebb: fixed generated .d.ts files for the config package
- Updated dependencies [e5cd44f5]
  - @graphql-mesh/types@0.23.0
  - @graphql-mesh/cache-inmemory-lru@0.4.27
  - @graphql-mesh/merger-stitching@0.7.5
  - @graphql-mesh/runtime@0.10.5

## 0.11.4

### Patch Changes

- Updated dependencies [2fd59a83]
  - @graphql-mesh/types@0.22.0
  - @graphql-mesh/cache-inmemory-lru@0.4.26
  - @graphql-mesh/merger-stitching@0.7.4
  - @graphql-mesh/runtime@0.10.4

## 0.11.3

### Patch Changes

- Updated dependencies [c064e3a8]
  - @graphql-mesh/types@0.21.1
  - @graphql-mesh/utils@0.8.1
  - @graphql-mesh/cache-inmemory-lru@0.4.25
  - @graphql-mesh/merger-stitching@0.7.3
  - @graphql-mesh/runtime@0.10.3

## 0.11.2

### Patch Changes

- Updated dependencies [1f0b2f1f]
- Updated dependencies [03f41cd0]
  - @graphql-mesh/merger-stitching@0.7.2
  - @graphql-mesh/runtime@0.10.2
  - @graphql-mesh/types@0.21.0
  - @graphql-mesh/cache-inmemory-lru@0.4.24

## 0.11.1

### Patch Changes

- Updated dependencies [1e7fd602]
  - @graphql-mesh/types@0.20.1
  - @graphql-mesh/cache-inmemory-lru@0.4.23
  - @graphql-mesh/merger-stitching@0.7.1
  - @graphql-mesh/runtime@0.10.1

## 0.11.0

### Minor Changes

- 2d14fcc3: bump graphql-tools to v7

### Patch Changes

- Updated dependencies [2d14fcc3]
- Updated dependencies [2d14fcc3]
  - @graphql-mesh/types@0.20.0
  - @graphql-mesh/merger-stitching@0.7.0
  - @graphql-mesh/runtime@0.10.0
  - @graphql-mesh/utils@0.8.0
  - @graphql-mesh/cache-inmemory-lru@0.4.22

## 0.10.19

### Patch Changes

- bf3e1d3a: feat(config): support code files in additionalTypeDefs

## 0.10.18

### Patch Changes

- Updated dependencies [c9a272f7]
  - @graphql-mesh/runtime@0.9.0

## 0.10.17

### Patch Changes

- Updated dependencies [c1b073de]
  - @graphql-mesh/runtime@0.8.0
  - @graphql-mesh/types@0.19.0
  - @graphql-mesh/utils@0.7.0
  - @graphql-mesh/cache-inmemory-lru@0.4.21
  - @graphql-mesh/merger-stitching@0.6.21

## 0.10.16

### Patch Changes

- Updated dependencies [5628fb14]
  - @graphql-mesh/types@0.18.0
  - @graphql-mesh/cache-inmemory-lru@0.4.20
  - @graphql-mesh/merger-stitching@0.6.20
  - @graphql-mesh/runtime@0.7.15

## 0.10.15

### Patch Changes

- Updated dependencies [0560e806]
  - @graphql-mesh/types@0.17.1
  - @graphql-mesh/cache-inmemory-lru@0.4.19
  - @graphql-mesh/merger-stitching@0.6.19
  - @graphql-mesh/runtime@0.7.14

## 0.10.14

### Patch Changes

- Updated dependencies [c26c8c56]
  - @graphql-mesh/types@0.17.0
  - @graphql-mesh/cache-inmemory-lru@0.4.18
  - @graphql-mesh/merger-stitching@0.6.18
  - @graphql-mesh/runtime@0.7.13

## 0.10.13

### Patch Changes

- Updated dependencies [3770af72]
  - @graphql-mesh/types@0.16.1
  - @graphql-mesh/cache-inmemory-lru@0.4.17
  - @graphql-mesh/merger-stitching@0.6.17
  - @graphql-mesh/runtime@0.7.12

## 0.10.12

### Patch Changes

- Updated dependencies [8d2628b8]
  - @graphql-mesh/merger-stitching@0.6.16

## 0.10.11

### Patch Changes

- Updated dependencies [3ee10180]
  - @graphql-mesh/types@0.16.0
  - @graphql-mesh/cache-inmemory-lru@0.4.16
  - @graphql-mesh/merger-stitching@0.6.15
  - @graphql-mesh/runtime@0.7.11

## 0.10.10

### Patch Changes

- Updated dependencies [0f17c58c]
  - @graphql-mesh/types@0.15.0
  - @graphql-mesh/cache-inmemory-lru@0.4.15
  - @graphql-mesh/merger-stitching@0.6.14
  - @graphql-mesh/runtime@0.7.10

## 0.10.9

### Patch Changes

- Updated dependencies [937c87d2]
  - @graphql-mesh/types@0.14.1
  - @graphql-mesh/cache-inmemory-lru@0.4.14
  - @graphql-mesh/merger-stitching@0.6.13
  - @graphql-mesh/runtime@0.7.9

## 0.10.8

### Patch Changes

- Updated dependencies [f6dae19b]
  - @graphql-mesh/runtime@0.7.8

## 0.10.7

### Patch Changes

- Updated dependencies [bd26407b]
  - @graphql-mesh/runtime@0.7.7

## 0.10.6

### Patch Changes

- Updated dependencies [1e0445ee]
  - @graphql-mesh/types@0.14.0
  - @graphql-mesh/cache-inmemory-lru@0.4.13
  - @graphql-mesh/merger-stitching@0.6.12
  - @graphql-mesh/runtime@0.7.6

## 0.10.5

### Patch Changes

- Updated dependencies [b50a68e3]
  - @graphql-mesh/types@0.13.0
  - @graphql-mesh/cache-inmemory-lru@0.4.12
  - @graphql-mesh/merger-stitching@0.6.11
  - @graphql-mesh/runtime@0.7.5

## 0.10.4

### Patch Changes

- Updated dependencies [3b658014]
- Updated dependencies [e2b34219]
- Updated dependencies [9a7a55c4]
- Updated dependencies [3b658014]
  - @graphql-mesh/merger-stitching@0.6.10
  - @graphql-mesh/types@0.12.0
  - @graphql-mesh/utils@0.6.0
  - @graphql-mesh/runtime@0.7.4
  - @graphql-mesh/cache-inmemory-lru@0.4.11

## 0.10.3

### Patch Changes

- a3b42cfd: fix(runtime): handle transforms correctly for single source
- Updated dependencies [864ca71d]
- Updated dependencies [2dedda3c]
- Updated dependencies [a3b42cfd]
  - @graphql-mesh/merger-stitching@0.6.9
  - @graphql-mesh/types@0.11.3
  - @graphql-mesh/cache-inmemory-lru@0.4.10
  - @graphql-mesh/runtime@0.7.3
  - @graphql-mesh/utils@0.5.4

## 0.10.2

### Patch Changes

- 6d624576: fix(types): fix Any scalar type in json schema
- Updated dependencies [6d624576]
  - @graphql-mesh/types@0.11.2
  - @graphql-mesh/cache-inmemory-lru@0.4.9
  - @graphql-mesh/merger-stitching@0.6.8
  - @graphql-mesh/runtime@0.7.2

## 0.10.1

### Patch Changes

- 405cec23: enhance(types): improve typings for PubSub
- Updated dependencies [405cec23]
  - @graphql-mesh/types@0.11.1
  - @graphql-mesh/cache-inmemory-lru@0.4.8
  - @graphql-mesh/merger-stitching@0.6.7
  - @graphql-mesh/runtime@0.7.1

## 0.10.0

### Minor Changes

- 48d89de2: feat(serve): able to provide custom handlers for webhooks
- 48d89de2: feat(runtime): replace hooks with pubsub logic

### Patch Changes

- Updated dependencies [2e7d4fb0]
- Updated dependencies [48d89de2]
  - @graphql-mesh/runtime@0.7.0
  - @graphql-mesh/types@0.11.0
  - @graphql-mesh/cache-inmemory-lru@0.4.7
  - @graphql-mesh/merger-stitching@0.6.6

## 0.9.0

### Minor Changes

- 79adf4b6: feat(config): support functions as config property

### Patch Changes

- Updated dependencies [79adf4b6]
- Updated dependencies [79adf4b6]
- Updated dependencies [2241323d]
  - @graphql-mesh/utils@0.5.3
  - @graphql-mesh/types@0.10.0
  - @graphql-mesh/merger-stitching@0.6.5
  - @graphql-mesh/runtime@0.6.5
  - @graphql-mesh/cache-inmemory-lru@0.4.6

## 0.8.4

### Patch Changes

- Updated dependencies [2d5cc25b]
  - @graphql-mesh/types@0.9.2
  - @graphql-mesh/cache-inmemory-lru@0.4.5
  - @graphql-mesh/merger-stitching@0.6.4
  - @graphql-mesh/runtime@0.6.4

## 0.8.3

### Patch Changes

- Updated dependencies [93ad5255]
  - @graphql-mesh/types@0.9.1
  - @graphql-mesh/cache-inmemory-lru@0.4.4
  - @graphql-mesh/merger-stitching@0.6.3
  - @graphql-mesh/runtime@0.6.3

## 0.8.2

### Patch Changes

- Updated dependencies [9900d2fa]
- Updated dependencies [9900d2fa]
  - @graphql-mesh/merger-stitching@0.6.2
  - @graphql-mesh/runtime@0.6.2
  - @graphql-mesh/utils@0.5.2

## 0.8.1

### Patch Changes

- Updated dependencies [c8d9695e]
- Updated dependencies [8f53be10]
  - @graphql-mesh/types@0.9.0
  - @graphql-mesh/utils@0.5.1
  - @graphql-mesh/cache-inmemory-lru@0.4.3
  - @graphql-mesh/merger-stitching@0.6.1
  - @graphql-mesh/runtime@0.6.1

## 0.8.0

### Minor Changes

- 6aef18be: enhance(config): support custom handlers, transforms and cache impl. in yaml/json config
  schema

### Patch Changes

- Updated dependencies [d2e56567]
- Updated dependencies [6aef18be]
- Updated dependencies [6aef18be]
  - @graphql-mesh/merger-stitching@0.6.0
  - @graphql-mesh/types@0.8.1
  - @graphql-mesh/runtime@0.6.0
  - @graphql-mesh/cache-inmemory-lru@0.4.2

## 0.7.0

### Minor Changes

- a789c312: feat(stitching): use batch execution

### Patch Changes

- Updated dependencies [a789c312]
  - @graphql-mesh/merger-stitching@0.5.0
  - @graphql-mesh/runtime@0.5.0
  - @graphql-mesh/types@0.8.0
  - @graphql-mesh/utils@0.5.0
  - @graphql-mesh/cache-inmemory-lru@0.4.1

## 0.6.0

### Minor Changes

- 718e7a16: fix(runtime): fix browser support

### Patch Changes

- Updated dependencies [718e7a16]
  - @graphql-mesh/cache-inmemory-lru@0.4.0
  - @graphql-mesh/merger-stitching@0.4.0
  - @graphql-mesh/runtime@0.4.0
  - @graphql-mesh/types@0.7.0
  - @graphql-mesh/utils@0.4.0

## 0.5.0

### Minor Changes

- a76d74bb: feat(config): able to configure serve command in mesh config file

### Patch Changes

- Updated dependencies [5067ac73]
- Updated dependencies [a76d74bb]
  - @graphql-mesh/types@0.6.0
  - @graphql-mesh/cache-inmemory-lru@0.3.2
  - @graphql-mesh/merger-stitching@0.3.2
  - @graphql-mesh/runtime@0.3.2

## 0.4.1

### Patch Changes

- Updated dependencies [dde7878b]
  - @graphql-mesh/runtime@0.3.1
  - @graphql-mesh/types@0.5.1
  - @graphql-mesh/cache-inmemory-lru@0.3.1
  - @graphql-mesh/merger-stitching@0.3.1

## 0.4.0

### Minor Changes

- 705c4626: introduce an independent config package

### Patch Changes

- Updated dependencies [705c4626]
  - @graphql-mesh/cache-inmemory-lru@0.3.0
  - @graphql-mesh/merger-stitching@0.3.0
  - @graphql-mesh/runtime@0.3.0
  - @graphql-mesh/types@0.5.0
  - @graphql-mesh/utils@0.3.0
