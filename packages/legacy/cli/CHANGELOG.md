# @graphql-mesh/cli

## 0.104.0

### Minor Changes

- [#9745](https://github.com/ardatan/graphql-mesh/pull/9745)
  [`080bc57`](https://github.com/ardatan/graphql-mesh/commit/080bc575d7f964fb219a797f903e77783f90966d)
  Thanks [@ardatan](https://github.com/ardatan)! - See `.changeset/node22-yoga6-shared.md` for the
  shared platform breaking change (Node `>=22.18.0`, GraphQL `^16 || ^17`, Hive logger/pubsub,
  destroy-pubsub replaced by disposables, promise helpers).

  ## Motivation

  Generated serve/SDK artifacts still assumed Mesh helpers and sometimes awaited `destroy()` on
  shutdown paths that should not block. Artifacts now follow AsyncDisposableStack + `fakePromise`
  like runtime.

  ## What changed ()
  - Generated artifacts import `AsyncDisposableStack` and `fakePromise` / `fakeRejectPromise`
  - Serve/polling shutdown may fire-and-forget `destroy()` where a hanging await was unnecessary

  ## How to migrate

  Rebuild CLI artifacts after upgrading `@graphql-mesh/cli` and update any forked templates.

  #### Example

  ```ts
  import { AsyncDisposableStack } from '@whatwg-node/disposablestack'
  import { fakePromise } from '@whatwg-node/promise-helpers'

  const disposables = new AsyncDisposableStack()
  fakePromise(mesh.destroy())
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

- [#10021](https://github.com/ardatan/graphql-mesh/pull/10021)
  [`0e4859e`](https://github.com/ardatan/graphql-mesh/commit/0e4859e7a6e70120766e1172d26f7edc171950e0)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`rimraf@^6.1.4` ↗︎](https://www.npmjs.com/package/rimraf/v/6.1.4) (from
    `^6.1.3`, in `dependencies`)

- [#9948](https://github.com/ardatan/graphql-mesh/pull/9948)
  [`549734f`](https://github.com/ardatan/graphql-mesh/commit/549734fd051161786281eb53d4ffab9d43be1e2c)
  Thanks [@ardatan](https://github.com/ardatan)! - Switch `mesh`, `gql-mesh`, and `graphql-mesh` CLI
  binaries to the ESM entrypoint (`dist/esm/bin.js`) matching `@graphql-mesh/compose-cli`, and
  update `open` usage in `serveMesh` to the v11 `{ app: { name } }` option format.

- [#9943](https://github.com/ardatan/graphql-mesh/pull/9943)
  [`21bbdba`](https://github.com/ardatan/graphql-mesh/commit/21bbdba9f9f90f517e281877525d85f1e9807a3a)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - Do not emit the schema enums and input
  types twice in the generated artifacts. `@graphql-codegen/typescript-operations` v7 re-emits the
  schema types used by the operations, which caused `Identifier has already been declared` errors
  when an operation referenced an enum.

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
  [`6d27fe6`](https://github.com/ardatan/graphql-mesh/commit/6d27fe6cfc6cacdbe69fcee857c578c65ab33f5e),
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
  [`a86eacb`](https://github.com/ardatan/graphql-mesh/commit/a86eacb12e47e8d343a771d5d27fbcb452070ca1),
  [`afe07c9`](https://github.com/ardatan/graphql-mesh/commit/afe07c9654cf75470d9acc594ccab28150d71e01)]:
  - @graphql-mesh/utils@0.108.0
  - @graphql-mesh/config@0.112.0
  - @graphql-mesh/cross-helpers@0.4.19
  - @graphql-mesh/http@0.110.0
  - @graphql-mesh/incontext-sdk-codegen@0.4.0
  - @graphql-mesh/runtime@0.110.0
  - @graphql-mesh/store@0.108.0
  - @graphql-mesh/types@0.108.0

## 0.103.4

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
  [`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248),
  [`f9cf22a`](https://github.com/ardatan/graphql-mesh/commit/f9cf22a61d52b5c9913df44781b376f657f7eebe),
  [`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248),
  [`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248),
  [`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248)]:
  - @graphql-mesh/config@0.111.3
  - @graphql-mesh/cross-helpers@0.4.18
  - @graphql-mesh/http@0.109.3
  - @graphql-mesh/incontext-sdk-codegen@0.3.3
  - @graphql-mesh/runtime@0.109.3
  - @graphql-mesh/store@0.107.3
  - @graphql-mesh/types@0.107.3
  - @graphql-mesh/utils@0.107.3

## 0.103.3

### Patch Changes

- [#9678](https://github.com/ardatan/graphql-mesh/pull/9678)
  [`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - dependencies updates:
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
  [`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c),
  [`58d3ab4`](https://github.com/ardatan/graphql-mesh/commit/58d3ab475a455ba4c924e07add6859b388783474),
  [`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c)]:
  - @graphql-mesh/config@0.111.2
  - @graphql-mesh/cross-helpers@0.4.17
  - @graphql-mesh/http@0.109.2
  - @graphql-mesh/incontext-sdk-codegen@0.3.2
  - @graphql-mesh/runtime@0.109.2
  - @graphql-mesh/store@0.107.2
  - @graphql-mesh/types@0.107.2
  - @graphql-mesh/utils@0.107.2

## 0.103.2

### Patch Changes

- Updated dependencies
  [[`c7f0f3f`](https://github.com/ardatan/graphql-mesh/commit/c7f0f3f264a2f50d2b949b1bff2c8af44b38465d),
  [`c7f0f3f`](https://github.com/ardatan/graphql-mesh/commit/c7f0f3f264a2f50d2b949b1bff2c8af44b38465d)]:
  - @graphql-mesh/types@0.107.1
  - @graphql-mesh/incontext-sdk-codegen@0.3.1
  - @graphql-mesh/config@0.111.1
  - @graphql-mesh/http@0.109.1
  - @graphql-mesh/runtime@0.109.1
  - @graphql-mesh/store@0.107.1
  - @graphql-mesh/utils@0.107.1

## 0.103.1

### Patch Changes

- [#9636](https://github.com/ardatan/graphql-mesh/pull/9636)
  [`6092e15`](https://github.com/ardatan/graphql-mesh/commit/6092e1539c92a0973569882955ae4bd5754a1b6d)
  Thanks [@ardatan](https://github.com/ardatan)! - When `package.json` is `"type": "module"`, emit
  Mesh artifacts as ESM `index.js` (not CJS, and not a missing `index.mjs`) so examples like
  hello-world-esm can start.

## 0.103.0

### Minor Changes

- [#9627](https://github.com/ardatan/graphql-mesh/pull/9627)
  [`51b15f4`](https://github.com/ardatan/graphql-mesh/commit/51b15f445e07c8f8d892e0a21f0ae5b638ada74e)
  Thanks [@copilot-swe-agent](https://github.com/apps/copilot-swe-agent)! - feat: serve GraphiQL
  offline via `serve.playground.offline`

  Air-gapped setups can bundle GraphiQL assets inline instead of loading them from a CDN:

  ```yaml
  serve:
    playground:
      offline: true
  ```

  `playground: true` / `false` is unchanged. Generated artifacts import
  `@graphql-yoga/render-graphiql` when offline mode is enabled.

### Patch Changes

- [#9627](https://github.com/ardatan/graphql-mesh/pull/9627)
  [`51b15f4`](https://github.com/ardatan/graphql-mesh/commit/51b15f445e07c8f8d892e0a21f0ae5b638ada74e)
  Thanks [@copilot-swe-agent](https://github.com/apps/copilot-swe-agent)! - dependencies updates:
  - Added dependency
    [`@graphql-yoga/render-graphiql@^5.21.2` ↗︎](https://www.npmjs.com/package/@graphql-yoga/render-graphiql/v/5.21.2)
    (to `dependencies`)

- [#9631](https://github.com/ardatan/graphql-mesh/pull/9631)
  [`ab73b38`](https://github.com/ardatan/graphql-mesh/commit/ab73b383c4ef294891dda6c9c8598a9651494762)
  Thanks [@ardatan](https://github.com/ardatan)! - Do not silently fall back to CDN GraphiQL when
  `serve.playground.offline` is set without `renderGraphiQL`, and document that
  `@graphql-yoga/render-graphiql` must be installed in the app.

- Updated dependencies
  [[`ab73b38`](https://github.com/ardatan/graphql-mesh/commit/ab73b383c4ef294891dda6c9c8598a9651494762),
  [`51b15f4`](https://github.com/ardatan/graphql-mesh/commit/51b15f445e07c8f8d892e0a21f0ae5b638ada74e)]:
  - @graphql-mesh/http@0.109.0
  - @graphql-mesh/types@0.107.0
  - @graphql-mesh/incontext-sdk-codegen@0.3.0
  - @graphql-mesh/config@0.111.0
  - @graphql-mesh/runtime@0.109.0
  - @graphql-mesh/store@0.107.0
  - @graphql-mesh/utils@0.107.0

## 0.102.0

### Patch Changes

- [#8280](https://github.com/ardatan/graphql-mesh/pull/8280)
  [`b14fe65`](https://github.com/ardatan/graphql-mesh/commit/b14fe65bb198357064ba5dd1a804fd39f3e3ed74)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - dependencies updates:
  - Added dependency [`get-tsconfig@^4.14.1` ↗︎](https://www.npmjs.com/package/get-tsconfig/v/4.14.1)
    (to `dependencies`)
  - Added dependency [`jiti@^2.7.0` ↗︎](https://www.npmjs.com/package/jiti/v/2.7.0) (to
    `dependencies`)
  - Removed dependency
    [`@graphql-mesh/include@^0.4.2` ↗︎](https://www.npmjs.com/package/@graphql-mesh/include/v/0.4.2)
    (from `dependencies`)

- [#9604](https://github.com/ardatan/graphql-mesh/pull/9604)
  [`11567cd`](https://github.com/ardatan/graphql-mesh/commit/11567cd6dbbbf59d15ee4702bd761cf758bd899b)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`ws@^8.21.2` ↗︎](https://www.npmjs.com/package/ws/v/8.21.2) (from `^8.21.1`,
    in `dependencies`)

- [#9608](https://github.com/ardatan/graphql-mesh/pull/9608)
  [`c90f5fb`](https://github.com/ardatan/graphql-mesh/commit/c90f5fb1f85c4e0772d48946a8820e991b59551a)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`graphql-ws@^6.2.1` ↗︎](https://www.npmjs.com/package/graphql-ws/v/6.2.1)
    (from `^6.2.0`, in `dependencies`)
  - Updated dependency [`ws@^8.21.3` ↗︎](https://www.npmjs.com/package/ws/v/8.21.3) (from `^8.21.2`,
    in `dependencies`)

- [#8280](https://github.com/ardatan/graphql-mesh/pull/8280)
  [`b14fe65`](https://github.com/ardatan/graphql-mesh/commit/b14fe65bb198357064ba5dd1a804fd39f3e3ed74)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - TypeScript importer and transpiler is now
  built-in

- Updated dependencies
  [[`cb846cb`](https://github.com/ardatan/graphql-mesh/commit/cb846cb178c7c5b8f8600ad9f23d12cb5092701c),
  [`a7cbeef`](https://github.com/ardatan/graphql-mesh/commit/a7cbeef58ddea00c8f55630f943bbe8ea19bba26),
  [`e148b13`](https://github.com/ardatan/graphql-mesh/commit/e148b13d083683ed0f2589b23b8174b87a48d78e),
  [`07c7b8e`](https://github.com/ardatan/graphql-mesh/commit/07c7b8eb16138131aaa08e56adf577528874cc40)]:
  - @graphql-mesh/incontext-sdk-codegen@0.2.0
  - @graphql-mesh/utils@0.106.0
  - @graphql-mesh/types@0.106.0
  - @graphql-mesh/config@0.110.0
  - @graphql-mesh/http@0.108.0
  - @graphql-mesh/runtime@0.108.0
  - @graphql-mesh/store@0.106.0

## 0.101.2

### Patch Changes

- Updated dependencies
  [[`969a1da`](https://github.com/ardatan/graphql-mesh/commit/969a1dacc3b5bb39380bd9495b25d3a2e01f0994),
  [`29d4acf`](https://github.com/ardatan/graphql-mesh/commit/29d4acf51063661b5913034e5efb5cdc2bc5d994)]:
  - @graphql-mesh/include@0.4.2

## 0.101.1

### Patch Changes

- [#9586](https://github.com/ardatan/graphql-mesh/pull/9586)
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^11.2.2` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.2.2)
    (from `^11.2.0`, in `dependencies`)

- [#9592](https://github.com/ardatan/graphql-mesh/pull/9592)
  [`7383889`](https://github.com/ardatan/graphql-mesh/commit/738388968fcb0701dbdd2a6dcb9791e8d43c02ec)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typescript@^6.1.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/6.1.0)
    (from `^6.0.2`, in `dependencies`)
- Updated dependencies
  [[`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08),
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08),
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08),
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08),
  [`7383889`](https://github.com/ardatan/graphql-mesh/commit/738388968fcb0701dbdd2a6dcb9791e8d43c02ec),
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08),
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08),
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08),
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08)]:
  - @graphql-mesh/config@0.109.1
  - @graphql-mesh/cross-helpers@0.4.16
  - @graphql-mesh/http@0.107.1
  - @graphql-mesh/incontext-sdk-codegen@0.1.1
  - @graphql-mesh/runtime@0.107.1
  - @graphql-mesh/store@0.105.1
  - @graphql-mesh/types@0.105.1
  - @graphql-mesh/utils@0.105.1
  - @graphql-mesh/include@0.4.1

## 0.101.0

### Patch Changes

- [#9583](https://github.com/ardatan/graphql-mesh/pull/9583)
  [`478676c`](https://github.com/ardatan/graphql-mesh/commit/478676c5f97caad1b11bec1a4a0270cf76736623)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency [`graphql-ws@^6.2.0` ↗︎](https://www.npmjs.com/package/graphql-ws/v/6.2.0)
    (from `^6.1.0`, in `dependencies`)

- [#9583](https://github.com/ardatan/graphql-mesh/pull/9583)
  [`478676c`](https://github.com/ardatan/graphql-mesh/commit/478676c5f97caad1b11bec1a4a0270cf76736623)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency [`graphql-ws@^6.2.0` ↗︎](https://www.npmjs.com/package/graphql-ws/v/6.2.0)
    (from `^6.1.0`, in `dependencies`)
- Updated dependencies
  [[`b7def27`](https://github.com/ardatan/graphql-mesh/commit/b7def2769c68ce62b3c54c1b7282c3941715f94f)]:
  - @graphql-mesh/types@0.105.0
  - @graphql-mesh/incontext-sdk-codegen@0.1.0
  - @graphql-mesh/config@0.109.0
  - @graphql-mesh/http@0.107.0
  - @graphql-mesh/runtime@0.107.0
  - @graphql-mesh/store@0.105.0
  - @graphql-mesh/utils@0.105.0
  - @graphql-mesh/include@0.4.0

## 0.100.54

### Patch Changes

- [#9465](https://github.com/ardatan/graphql-mesh/pull/9465)
  [`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9)
  Thanks [@zcag](https://github.com/zcag)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typescript@^6.0.2` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/6.0.2)
    (from `^5.0.10`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/config@^0.108.45` ↗︎](https://www.npmjs.com/package/@graphql-mesh/config/v/0.108.45)
    (from `^0.108.44`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/http@^0.106.43` ↗︎](https://www.npmjs.com/package/@graphql-mesh/http/v/0.106.43)
    (from `^0.106.42`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/include@^0.3.40` ↗︎](https://www.npmjs.com/package/@graphql-mesh/include/v/0.3.40)
    (from `^0.3.39`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/incontext-sdk-codegen@^0.0.18` ↗︎](https://www.npmjs.com/package/@graphql-mesh/incontext-sdk-codegen/v/0.0.18)
    (from `^0.0.17`, in `dependencies`)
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
    [`@graphql-tools/utils@^11.1.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.1.1)
    (from `^11.1.0`, in `dependencies`)
  - Updated dependency [`cosmiconfig@^9.0.2` ↗︎](https://www.npmjs.com/package/cosmiconfig/v/9.0.2)
    (from `^9.0.1`, in `dependencies`)
  - Updated dependency [`graphql-tag@^2.12.7` ↗︎](https://www.npmjs.com/package/graphql-tag/v/2.12.7)
    (from `^2.12.6`, in `dependencies`)
  - Updated dependency [`typescript@^6.0.3` ↗︎](https://www.npmjs.com/package/typescript/v/6.0.3)
    (from `^6.0.2`, in `dependencies`)
  - Updated dependency [`ws@^8.21.0` ↗︎](https://www.npmjs.com/package/ws/v/8.21.0) (from `^8.20.0`,
    in `dependencies`)

- [#9527](https://github.com/ardatan/graphql-mesh/pull/9527)
  [`59a2e76`](https://github.com/ardatan/graphql-mesh/commit/59a2e76f34757a4688705bd63be59e2945b2c6ad)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typescript@^6.0.2` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/6.0.2)
    (from `^6.0.1`, in `dependencies`)
  - Updated dependency [`cosmiconfig@^9.0.2` ↗︎](https://www.npmjs.com/package/cosmiconfig/v/9.0.2)
    (from `^9.0.1`, in `dependencies`)
  - Updated dependency [`graphql-tag@^2.12.7` ↗︎](https://www.npmjs.com/package/graphql-tag/v/2.12.7)
    (from `^2.12.6`, in `dependencies`)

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

- [#9550](https://github.com/ardatan/graphql-mesh/pull/9550)
  [`9aea3e9`](https://github.com/ardatan/graphql-mesh/commit/9aea3e9ad64deabc7ffd1e5855bff7e101ddff7f)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/core@^6.2.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/core/v/6.2.0)
    (from `^5.0.2`, in `dependencies`)

- [#9558](https://github.com/ardatan/graphql-mesh/pull/9558)
  [`cfa9cd9`](https://github.com/ardatan/graphql-mesh/commit/cfa9cd9fbd8df765218c280683cc694148d6fe39)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`graphql-ws@^6.1.0` ↗︎](https://www.npmjs.com/package/graphql-ws/v/6.1.0)
    (from `^6.0.8`, in `dependencies`)

- [#9559](https://github.com/ardatan/graphql-mesh/pull/9559)
  [`d205b62`](https://github.com/ardatan/graphql-mesh/commit/d205b62d84ab20c04f2d1efe6cfd488019f27ca0)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`ws@^8.21.1` ↗︎](https://www.npmjs.com/package/ws/v/8.21.1) (from `^8.21.0`,
    in `dependencies`)
- Updated dependencies
  [[`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9),
  [`59a2e76`](https://github.com/ardatan/graphql-mesh/commit/59a2e76f34757a4688705bd63be59e2945b2c6ad),
  [`6282a71`](https://github.com/ardatan/graphql-mesh/commit/6282a71a56fe3d640e8d84f3459ad2ad7ab1edad),
  [`b28d9ec`](https://github.com/ardatan/graphql-mesh/commit/b28d9ec67ace89503fda762049b09111409b43bd),
  [`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9),
  [`6282a71`](https://github.com/ardatan/graphql-mesh/commit/6282a71a56fe3d640e8d84f3459ad2ad7ab1edad),
  [`b28d9ec`](https://github.com/ardatan/graphql-mesh/commit/b28d9ec67ace89503fda762049b09111409b43bd),
  [`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9),
  [`59a2e76`](https://github.com/ardatan/graphql-mesh/commit/59a2e76f34757a4688705bd63be59e2945b2c6ad),
  [`6282a71`](https://github.com/ardatan/graphql-mesh/commit/6282a71a56fe3d640e8d84f3459ad2ad7ab1edad),
  [`b28d9ec`](https://github.com/ardatan/graphql-mesh/commit/b28d9ec67ace89503fda762049b09111409b43bd),
  [`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9),
  [`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9),
  [`59a2e76`](https://github.com/ardatan/graphql-mesh/commit/59a2e76f34757a4688705bd63be59e2945b2c6ad),
  [`6282a71`](https://github.com/ardatan/graphql-mesh/commit/6282a71a56fe3d640e8d84f3459ad2ad7ab1edad),
  [`b28d9ec`](https://github.com/ardatan/graphql-mesh/commit/b28d9ec67ace89503fda762049b09111409b43bd),
  [`9aea3e9`](https://github.com/ardatan/graphql-mesh/commit/9aea3e9ad64deabc7ffd1e5855bff7e101ddff7f),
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
  - @graphql-mesh/config@0.108.46
  - @graphql-mesh/cross-helpers@0.4.15
  - @graphql-mesh/http@0.106.44
  - @graphql-mesh/include@0.3.41
  - @graphql-mesh/incontext-sdk-codegen@0.0.19
  - @graphql-mesh/runtime@0.106.40
  - @graphql-mesh/store@0.104.40
  - @graphql-mesh/types@0.104.30
  - @graphql-mesh/utils@0.104.38

## 0.100.53

### Patch Changes

- [#9471](https://github.com/ardatan/graphql-mesh/pull/9471)
  [`dbb27e6`](https://github.com/ardatan/graphql-mesh/commit/dbb27e635efbc621a3e07d594ad716f4cec1902f)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`typescript@^6.0.3` ↗︎](https://www.npmjs.com/package/typescript/v/6.0.3)
    (from `^6.0.2`, in `dependencies`)

- [#9488](https://github.com/ardatan/graphql-mesh/pull/9488)
  [`f66010a`](https://github.com/ardatan/graphql-mesh/commit/f66010a83d75f83bf28dadf4d4d029bbdd47ad20)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`ws@^8.20.1` ↗︎](https://www.npmjs.com/package/ws/v/8.20.1) (from `^8.20.0`,
    in `dependencies`)

- [#9499](https://github.com/ardatan/graphql-mesh/pull/9499)
  [`d957a64`](https://github.com/ardatan/graphql-mesh/commit/d957a64df17a7d27ffc2cef57c6cc8853544165c)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typescript@^6.0.1` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/6.0.1)
    (from `^5.0.10`, in `dependencies`)

- [#9503](https://github.com/ardatan/graphql-mesh/pull/9503)
  [`69a8aac`](https://github.com/ardatan/graphql-mesh/commit/69a8aacd0566879cbd6fe806de3dfd43635f43d6)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`ws@^8.21.0` ↗︎](https://www.npmjs.com/package/ws/v/8.21.0) (from `^8.20.1`,
    in `dependencies`)

- [#9504](https://github.com/ardatan/graphql-mesh/pull/9504)
  [`df3ebd7`](https://github.com/ardatan/graphql-mesh/commit/df3ebd703390658c879c3fab2184f1f0de205a0c)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`ws@^8.21.0` ↗︎](https://www.npmjs.com/package/ws/v/8.21.0) (from `^8.20.1`,
    in `dependencies`)
- Updated dependencies
  [[`1da4b45`](https://github.com/ardatan/graphql-mesh/commit/1da4b4592fb8611c90004419a4362fefac51d63f),
  [`b94f803`](https://github.com/ardatan/graphql-mesh/commit/b94f803b02c8b3f3bb0dd83c2a4746a196a255f2),
  [`1da4b45`](https://github.com/ardatan/graphql-mesh/commit/1da4b4592fb8611c90004419a4362fefac51d63f),
  [`fa18e2d`](https://github.com/ardatan/graphql-mesh/commit/fa18e2dcb672c844274c6a0bef62a2f548402cfa),
  [`d957a64`](https://github.com/ardatan/graphql-mesh/commit/d957a64df17a7d27ffc2cef57c6cc8853544165c),
  [`1da4b45`](https://github.com/ardatan/graphql-mesh/commit/1da4b4592fb8611c90004419a4362fefac51d63f),
  [`fa18e2d`](https://github.com/ardatan/graphql-mesh/commit/fa18e2dcb672c844274c6a0bef62a2f548402cfa),
  [`0b0b74c`](https://github.com/ardatan/graphql-mesh/commit/0b0b74cf7691315aa86d16b644c5a523c147d44c),
  [`1da4b45`](https://github.com/ardatan/graphql-mesh/commit/1da4b4592fb8611c90004419a4362fefac51d63f),
  [`fa18e2d`](https://github.com/ardatan/graphql-mesh/commit/fa18e2dcb672c844274c6a0bef62a2f548402cfa),
  [`1da4b45`](https://github.com/ardatan/graphql-mesh/commit/1da4b4592fb8611c90004419a4362fefac51d63f),
  [`fa18e2d`](https://github.com/ardatan/graphql-mesh/commit/fa18e2dcb672c844274c6a0bef62a2f548402cfa),
  [`7cfc2a0`](https://github.com/ardatan/graphql-mesh/commit/7cfc2a0a04407313b464420851ebee0a40bbc2d3)]:
  - @graphql-mesh/config@0.108.45
  - @graphql-mesh/include@0.3.40
  - @graphql-mesh/incontext-sdk-codegen@0.0.18
  - @graphql-mesh/runtime@0.106.39
  - @graphql-mesh/store@0.104.39
  - @graphql-mesh/types@0.104.29
  - @graphql-mesh/utils@0.104.37
  - @graphql-mesh/http@0.106.43

## 0.100.52

### Patch Changes

- [#9449](https://github.com/ardatan/graphql-mesh/pull/9449)
  [`3aabd36`](https://github.com/ardatan/graphql-mesh/commit/3aabd36e7a6b5573e985e2836c624e0ab3a6b08c)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typescript-generic-sdk@^5.0.1` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-generic-sdk/v/5.0.1)
    (from `^5.0.0`, in `dependencies`)
  - Updated dependency [`ajv@^8.20.0` ↗︎](https://www.npmjs.com/package/ajv/v/8.20.0) (from
    `^8.18.0`, in `dependencies`)

## 0.100.51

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
  [`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4),
  [`fa6f8ee`](https://github.com/ardatan/graphql-mesh/commit/fa6f8ee58af8b4203cc5fe1f9c79b7c266d25257),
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
  - @graphql-mesh/config@0.108.44
  - @graphql-mesh/cross-helpers@0.4.14
  - @graphql-mesh/http@0.106.42
  - @graphql-mesh/include@0.3.39
  - @graphql-mesh/incontext-sdk-codegen@0.0.17
  - @graphql-mesh/runtime@0.106.38
  - @graphql-mesh/store@0.104.38
  - @graphql-mesh/types@0.104.28
  - @graphql-mesh/utils@0.104.36

## 0.100.50

### Patch Changes

- [#9424](https://github.com/ardatan/graphql-mesh/pull/9424)
  [`3acfd01`](https://github.com/ardatan/graphql-mesh/commit/3acfd01f0b4190717dcc223e8dcdeb04945c1eeb)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/core@^5.0.2` ↗︎](https://www.npmjs.com/package/@graphql-codegen/core/v/5.0.2)
    (from `^5.0.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typed-document-node@^6.1.8` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typed-document-node/v/6.1.8)
    (from `^6.1.7`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript@^5.0.10` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/5.0.10)
    (from `^5.0.9`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-operations@^5.1.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-operations/v/5.1.0)
    (from `^5.0.9`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-resolvers@^5.1.8` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-resolvers/v/5.1.8)
    (from `^5.1.7`, in `dependencies`)
  - Updated dependency [`dotenv@^17.4.2` ↗︎](https://www.npmjs.com/package/dotenv/v/17.4.2) (from
    `^17.4.1`, in `dependencies`)
- Updated dependencies
  [[`3acfd01`](https://github.com/ardatan/graphql-mesh/commit/3acfd01f0b4190717dcc223e8dcdeb04945c1eeb),
  [`3acfd01`](https://github.com/ardatan/graphql-mesh/commit/3acfd01f0b4190717dcc223e8dcdeb04945c1eeb)]:
  - @graphql-mesh/include@0.3.38
  - @graphql-mesh/incontext-sdk-codegen@0.0.16

## 0.100.49

### Patch Changes

- [#9406](https://github.com/ardatan/graphql-mesh/pull/9406)
  [`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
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
  [`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5),
  [`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5)]:
  - @graphql-mesh/config@0.108.43
  - @graphql-mesh/cross-helpers@0.4.13
  - @graphql-mesh/http@0.106.41
  - @graphql-mesh/incontext-sdk-codegen@0.0.15
  - @graphql-mesh/runtime@0.106.37
  - @graphql-mesh/store@0.104.37
  - @graphql-mesh/types@0.104.27
  - @graphql-mesh/utils@0.104.35
  - @graphql-mesh/include@0.3.37

## 0.100.48

### Patch Changes

- [#9396](https://github.com/ardatan/graphql-mesh/pull/9396)
  [`5904514`](https://github.com/ardatan/graphql-mesh/commit/5904514273b0d29fc4581bbddf082b392175640a)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`dotenv@^17.4.1` ↗︎](https://www.npmjs.com/package/dotenv/v/17.4.1) (from
    `^17.4.0`, in `dependencies`)
- Updated dependencies
  [[`5904514`](https://github.com/ardatan/graphql-mesh/commit/5904514273b0d29fc4581bbddf082b392175640a),
  [`5904514`](https://github.com/ardatan/graphql-mesh/commit/5904514273b0d29fc4581bbddf082b392175640a),
  [`5904514`](https://github.com/ardatan/graphql-mesh/commit/5904514273b0d29fc4581bbddf082b392175640a),
  [`5904514`](https://github.com/ardatan/graphql-mesh/commit/5904514273b0d29fc4581bbddf082b392175640a)]:
  - @graphql-mesh/config@0.108.42
  - @graphql-mesh/http@0.106.40
  - @graphql-mesh/include@0.3.36
  - @graphql-mesh/incontext-sdk-codegen@0.0.14

## 0.100.47

### Patch Changes

- Updated dependencies
  [[`d874091`](https://github.com/ardatan/graphql-mesh/commit/d874091f0711ef7cb376b3f121d891911a2ca52b),
  [`d874091`](https://github.com/ardatan/graphql-mesh/commit/d874091f0711ef7cb376b3f121d891911a2ca52b)]:
  - @graphql-mesh/config@0.108.41
  - @graphql-mesh/http@0.106.39

## 0.100.46

### Patch Changes

- [#9386](https://github.com/ardatan/graphql-mesh/pull/9386)
  [`efd48d3`](https://github.com/ardatan/graphql-mesh/commit/efd48d3e994b4db8415bc3eaf929bfbc40d80983)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`dotenv@^17.4.0` ↗︎](https://www.npmjs.com/package/dotenv/v/17.4.0) (from
    `^17.3.1`, in `dependencies`)
- Updated dependencies
  [[`efd48d3`](https://github.com/ardatan/graphql-mesh/commit/efd48d3e994b4db8415bc3eaf929bfbc40d80983),
  [`95a2d10`](https://github.com/ardatan/graphql-mesh/commit/95a2d10aa98bf5818debb7e1a21d493cea6dada2),
  [`efd48d3`](https://github.com/ardatan/graphql-mesh/commit/efd48d3e994b4db8415bc3eaf929bfbc40d80983),
  [`efd48d3`](https://github.com/ardatan/graphql-mesh/commit/efd48d3e994b4db8415bc3eaf929bfbc40d80983),
  [`95a2d10`](https://github.com/ardatan/graphql-mesh/commit/95a2d10aa98bf5818debb7e1a21d493cea6dada2),
  [`95a2d10`](https://github.com/ardatan/graphql-mesh/commit/95a2d10aa98bf5818debb7e1a21d493cea6dada2),
  [`95a2d10`](https://github.com/ardatan/graphql-mesh/commit/95a2d10aa98bf5818debb7e1a21d493cea6dada2),
  [`95a2d10`](https://github.com/ardatan/graphql-mesh/commit/95a2d10aa98bf5818debb7e1a21d493cea6dada2)]:
  - @graphql-mesh/config@0.108.40
  - @graphql-mesh/http@0.106.38
  - @graphql-mesh/include@0.3.35
  - @graphql-mesh/incontext-sdk-codegen@0.0.13
  - @graphql-mesh/runtime@0.106.36
  - @graphql-mesh/types@0.104.26
  - @graphql-mesh/utils@0.104.34
  - @graphql-mesh/store@0.104.36

## 0.100.45

### Patch Changes

- Updated dependencies
  [[`51841d5`](https://github.com/ardatan/graphql-mesh/commit/51841d58a035095bb2740aad81dc4bf6e9be4e22)]:
  - @graphql-mesh/incontext-sdk-codegen@0.0.12

## 0.100.44

### Patch Changes

- [#9336](https://github.com/ardatan/graphql-mesh/pull/9336)
  [`8536e3f`](https://github.com/ardatan/graphql-mesh/commit/8536e3fec16fe2d1b31e2b43cf8684d347d348c5)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`typescript@^6.0.2` ↗︎](https://www.npmjs.com/package/typescript/v/6.0.2)
    (from `^5.4.2`, in `dependencies`)

- [#9360](https://github.com/ardatan/graphql-mesh/pull/9360)
  [`45bb6de`](https://github.com/ardatan/graphql-mesh/commit/45bb6dec17b81e9048945e4d3a3dd741a6f4824b)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`ws@^8.20.0` ↗︎](https://www.npmjs.com/package/ws/v/8.20.0) (from `^8.19.0`,
    in `dependencies`)

- [#9370](https://github.com/ardatan/graphql-mesh/pull/9370)
  [`3df9831`](https://github.com/ardatan/graphql-mesh/commit/3df9831771d8d5da5f6fab0144121fcdee4c79e1)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`typescript@^6.0.2` ↗︎](https://www.npmjs.com/package/typescript/v/6.0.2)
    (from `^5.4.2`, in `dependencies`)

- [#9372](https://github.com/ardatan/graphql-mesh/pull/9372)
  [`a0b0a27`](https://github.com/ardatan/graphql-mesh/commit/a0b0a2771304af1b9488eb2cc9b943fd5eabf59f)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`graphql-ws@^6.0.8` ↗︎](https://www.npmjs.com/package/graphql-ws/v/6.0.8)
    (from `^6.0.7`, in `dependencies`)
- Updated dependencies
  [[`45bb6de`](https://github.com/ardatan/graphql-mesh/commit/45bb6dec17b81e9048945e4d3a3dd741a6f4824b),
  [`0b26fa5`](https://github.com/ardatan/graphql-mesh/commit/0b26fa5855c64092e4560488a9b54c656b72ec75),
  [`46d8eed`](https://github.com/ardatan/graphql-mesh/commit/46d8eed3af7a7531e744da1d6b3449c332e3abb1)]:
  - @graphql-mesh/include@0.3.34
  - @graphql-mesh/incontext-sdk-codegen@0.0.11
  - @graphql-mesh/utils@0.104.33
  - @graphql-mesh/config@0.108.39
  - @graphql-mesh/http@0.106.37
  - @graphql-mesh/runtime@0.106.35
  - @graphql-mesh/store@0.104.35

## 0.100.43

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.34
  - @graphql-mesh/utils@0.104.32
  - @graphql-mesh/config@0.108.38
  - @graphql-mesh/http@0.106.36
  - @graphql-mesh/include@0.3.33
  - @graphql-mesh/incontext-sdk-codegen@0.0.10
  - @graphql-mesh/store@0.104.34

## 0.100.42

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.33
  - @graphql-mesh/utils@0.104.31
  - @graphql-mesh/config@0.108.37
  - @graphql-mesh/http@0.106.35
  - @graphql-mesh/include@0.3.32
  - @graphql-mesh/incontext-sdk-codegen@0.0.9
  - @graphql-mesh/store@0.104.33

## 0.100.41

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/config@0.108.36
  - @graphql-mesh/runtime@0.106.32
  - @graphql-mesh/utils@0.104.30
  - @graphql-mesh/http@0.106.34
  - @graphql-mesh/include@0.3.31
  - @graphql-mesh/incontext-sdk-codegen@0.0.8
  - @graphql-mesh/store@0.104.32

## 0.100.40

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.31
  - @graphql-mesh/utils@0.104.29
  - @graphql-mesh/config@0.108.35
  - @graphql-mesh/http@0.106.33
  - @graphql-mesh/include@0.3.30
  - @graphql-mesh/incontext-sdk-codegen@0.0.7
  - @graphql-mesh/store@0.104.31

## 0.100.39

### Patch Changes

- [#9332](https://github.com/ardatan/graphql-mesh/pull/9332)
  [`78d1cd4`](https://github.com/ardatan/graphql-mesh/commit/78d1cd477d47be3ebdcac7133e41f30cf6bf67c6)
  Thanks [@JacksonDahl2](https://github.com/JacksonDahl2)! - Fix: Added a .catch() to the initial
  meshInstance$ assignment in the getBuiltMesh code generation template
  (packages/legacy/cli/src/commands/ts-artifacts.ts) that resets meshInstance$ to undefined on
  failure, allowing the next call to retry.
- Updated dependencies
  [[`300aea0`](https://github.com/ardatan/graphql-mesh/commit/300aea0f32edb9da7a13562fbec35bf31fb40a91),
  [`300aea0`](https://github.com/ardatan/graphql-mesh/commit/300aea0f32edb9da7a13562fbec35bf31fb40a91),
  [`300aea0`](https://github.com/ardatan/graphql-mesh/commit/300aea0f32edb9da7a13562fbec35bf31fb40a91),
  [`300aea0`](https://github.com/ardatan/graphql-mesh/commit/300aea0f32edb9da7a13562fbec35bf31fb40a91)]:
  - @graphql-mesh/incontext-sdk-codegen@0.0.6
  - @graphql-mesh/runtime@0.106.30
  - @graphql-mesh/types@0.104.25
  - @graphql-mesh/utils@0.104.28
  - @graphql-mesh/config@0.108.34
  - @graphql-mesh/http@0.106.32
  - @graphql-mesh/store@0.104.30
  - @graphql-mesh/include@0.3.29

## 0.100.38

### Patch Changes

- Updated dependencies
  [[`2c80833`](https://github.com/ardatan/graphql-mesh/commit/2c80833a1a11531aa37d35f9e64d9e97e1c6d728),
  [`2c80833`](https://github.com/ardatan/graphql-mesh/commit/2c80833a1a11531aa37d35f9e64d9e97e1c6d728),
  [`2c80833`](https://github.com/ardatan/graphql-mesh/commit/2c80833a1a11531aa37d35f9e64d9e97e1c6d728),
  [`2c80833`](https://github.com/ardatan/graphql-mesh/commit/2c80833a1a11531aa37d35f9e64d9e97e1c6d728)]:
  - @graphql-mesh/incontext-sdk-codegen@0.0.5
  - @graphql-mesh/runtime@0.106.29
  - @graphql-mesh/types@0.104.24
  - @graphql-mesh/utils@0.104.27
  - @graphql-mesh/config@0.108.33
  - @graphql-mesh/http@0.106.31
  - @graphql-mesh/store@0.104.29
  - @graphql-mesh/include@0.3.28

## 0.100.37

### Patch Changes

- Updated dependencies
  [[`5d38d11`](https://github.com/ardatan/graphql-mesh/commit/5d38d11174172e27f3f0fd7588a83d481117d96c)]:
  - @graphql-mesh/incontext-sdk-codegen@0.0.4
  - @graphql-mesh/runtime@0.106.28
  - @graphql-mesh/utils@0.104.26
  - @graphql-mesh/config@0.108.32
  - @graphql-mesh/http@0.106.30
  - @graphql-mesh/include@0.3.27
  - @graphql-mesh/store@0.104.28

## 0.100.36

### Patch Changes

- Updated dependencies
  [[`66aaedf`](https://github.com/ardatan/graphql-mesh/commit/66aaedf79a78a159e09b1e210d92b5f9a6d77497)]:
  - @graphql-mesh/incontext-sdk-codegen@0.0.2

## 0.100.35

### Patch Changes

- [#9295](https://github.com/ardatan/graphql-mesh/pull/9295)
  [`d90b2c9`](https://github.com/ardatan/graphql-mesh/commit/d90b2c9b97ae6db771a006c3e24b8521b626d5bd)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Added dependency
    [`@graphql-mesh/incontext-sdk-codegen@^0.0.0` ↗︎](https://www.npmjs.com/package/@graphql-mesh/incontext-sdk-codegen/v/0.0.0)
    (to `dependencies`)

- [#9295](https://github.com/ardatan/graphql-mesh/pull/9295)
  [`d90b2c9`](https://github.com/ardatan/graphql-mesh/commit/d90b2c9b97ae6db771a006c3e24b8521b626d5bd)
  Thanks [@ardatan](https://github.com/ardatan)! - Introduce a new codegen plugin for InContext SDK
  types

- Updated dependencies
  [[`d90b2c9`](https://github.com/ardatan/graphql-mesh/commit/d90b2c9b97ae6db771a006c3e24b8521b626d5bd)]:
  - @graphql-mesh/incontext-sdk-codegen@0.0.1

## 0.100.34

### Patch Changes

- [#9291](https://github.com/ardatan/graphql-mesh/pull/9291)
  [`dd6f9ef`](https://github.com/ardatan/graphql-mesh/commit/dd6f9ef66a753e6e4e02fea563f7a691928db5f8)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typescript-generic-sdk@^5.0.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-generic-sdk/v/5.0.0)
    (from `^4.1.0`, in `dependencies`)
- Updated dependencies
  [[`bf8c904`](https://github.com/ardatan/graphql-mesh/commit/bf8c90428614f9753e705ab6e315b15317db2f9e),
  [`2c11723`](https://github.com/ardatan/graphql-mesh/commit/2c1172385f90b1b2783663870eccb7b4fff7ef71),
  [`bf8c904`](https://github.com/ardatan/graphql-mesh/commit/bf8c90428614f9753e705ab6e315b15317db2f9e)]:
  - @graphql-mesh/config@0.108.31
  - @graphql-mesh/http@0.106.29

## 0.100.33

### Patch Changes

- [#9284](https://github.com/ardatan/graphql-mesh/pull/9284)
  [`485ca58`](https://github.com/ardatan/graphql-mesh/commit/485ca58e8b692c2d8cb2c654dc17fde5ba69078f)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/core@^5.0.1` ↗︎](https://www.npmjs.com/package/@graphql-codegen/core/v/5.0.1)
    (from `^5.0.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typed-document-node@^6.1.7` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typed-document-node/v/6.1.7)
    (from `^6.1.6`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript@^5.0.9` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/5.0.9)
    (from `^5.0.8`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-operations@^5.0.9` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-operations/v/5.0.9)
    (from `^5.0.8`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-resolvers@^5.1.7` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-resolvers/v/5.1.7)
    (from `^5.1.6`, in `dependencies`)
- Updated dependencies
  [[`4f81520`](https://github.com/ardatan/graphql-mesh/commit/4f815200bde9abc509e6ce94a755b4eda333a112),
  [`4f81520`](https://github.com/ardatan/graphql-mesh/commit/4f815200bde9abc509e6ce94a755b4eda333a112)]:
  - @graphql-mesh/config@0.108.30
  - @graphql-mesh/types@0.104.23
  - @graphql-mesh/http@0.106.28
  - @graphql-mesh/runtime@0.106.27
  - @graphql-mesh/store@0.104.27
  - @graphql-mesh/utils@0.104.25
  - @graphql-mesh/include@0.3.26

## 0.100.32

### Patch Changes

- [#9274](https://github.com/ardatan/graphql-mesh/pull/9274)
  [`ace8c95`](https://github.com/ardatan/graphql-mesh/commit/ace8c958b407c95e2c836afe65cf68df178c0201)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`cosmiconfig@^9.0.1` ↗︎](https://www.npmjs.com/package/cosmiconfig/v/9.0.1)
    (from `^9.0.0`, in `dependencies`)

## 0.100.31

### Patch Changes

- Updated dependencies
  [[`a442cbe`](https://github.com/ardatan/graphql-mesh/commit/a442cbe66898dcc5ddb2451e268176fa4cd97633),
  [`a442cbe`](https://github.com/ardatan/graphql-mesh/commit/a442cbe66898dcc5ddb2451e268176fa4cd97633),
  [`a442cbe`](https://github.com/ardatan/graphql-mesh/commit/a442cbe66898dcc5ddb2451e268176fa4cd97633),
  [`080aca9`](https://github.com/ardatan/graphql-mesh/commit/080aca90b3d102791d01ee4d3a9405dacadb06da)]:
  - @graphql-mesh/runtime@0.106.26
  - @graphql-mesh/types@0.104.22
  - @graphql-mesh/utils@0.104.24
  - @graphql-mesh/config@0.108.29
  - @graphql-mesh/http@0.106.27
  - @graphql-mesh/store@0.104.26
  - @graphql-mesh/include@0.3.25

## 0.100.30

### Patch Changes

- [#9242](https://github.com/ardatan/graphql-mesh/pull/9242)
  [`58b1e03`](https://github.com/ardatan/graphql-mesh/commit/58b1e03414146df6ea7c865bc3c3cc6078ac84da)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typed-document-node@^6.1.6` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typed-document-node/v/6.1.6)
    (from `^6.1.5`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript@^5.0.8` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/5.0.8)
    (from `^5.0.6`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-operations@^5.0.8` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-operations/v/5.0.8)
    (from `^5.0.6`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-resolvers@^5.1.6` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-resolvers/v/5.1.6)
    (from `^5.1.4`, in `dependencies`)
  - Updated dependency [`dotenv@^17.3.1` ↗︎](https://www.npmjs.com/package/dotenv/v/17.3.1) (from
    `^17.2.4`, in `dependencies`)
  - Updated dependency [`rimraf@^6.1.3` ↗︎](https://www.npmjs.com/package/rimraf/v/6.1.3) (from
    `^6.1.2`, in `dependencies`)
- Updated dependencies
  [[`58b1e03`](https://github.com/ardatan/graphql-mesh/commit/58b1e03414146df6ea7c865bc3c3cc6078ac84da)]:
  - @graphql-mesh/include@0.3.24

## 0.100.29

### Patch Changes

- [#9229](https://github.com/ardatan/graphql-mesh/pull/9229)
  [`ec81ee4`](https://github.com/ardatan/graphql-mesh/commit/ec81ee4927ffb9a9e3cd450d822d453338f5b1c5)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`ajv@^8.18.0` ↗︎](https://www.npmjs.com/package/ajv/v/8.18.0) (from
    `^8.12.0`, in `dependencies`)

- [#9238](https://github.com/ardatan/graphql-mesh/pull/9238)
  [`9d8b2b0`](https://github.com/ardatan/graphql-mesh/commit/9d8b2b05544d5238ad9d87837fd909cdccd547dd)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`ajv@^8.18.0` ↗︎](https://www.npmjs.com/package/ajv/v/8.18.0) (from
    `^8.12.0`, in `dependencies`)

## 0.100.28

### Patch Changes

- Updated dependencies
  [[`bf58d6d`](https://github.com/ardatan/graphql-mesh/commit/bf58d6d710f653baf621680e7e86b463a658fd28),
  [`bf58d6d`](https://github.com/ardatan/graphql-mesh/commit/bf58d6d710f653baf621680e7e86b463a658fd28),
  [`d213cd9`](https://github.com/ardatan/graphql-mesh/commit/d213cd912412c65602120243094795c9a1b5a28e),
  [`d213cd9`](https://github.com/ardatan/graphql-mesh/commit/d213cd912412c65602120243094795c9a1b5a28e),
  [`d213cd9`](https://github.com/ardatan/graphql-mesh/commit/d213cd912412c65602120243094795c9a1b5a28e)]:
  - @graphql-mesh/config@0.108.28
  - @graphql-mesh/runtime@0.106.25
  - @graphql-mesh/types@0.104.21
  - @graphql-mesh/utils@0.104.23
  - @graphql-mesh/http@0.106.26
  - @graphql-mesh/store@0.104.25
  - @graphql-mesh/include@0.3.23

## 0.100.27

### Patch Changes

- [#9187](https://github.com/ardatan/graphql-mesh/pull/9187)
  [`e077ce4`](https://github.com/ardatan/graphql-mesh/commit/e077ce4afbb9b97642f5d14c8f93e1a2c1641b45)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`graphql-ws@^6.0.7` ↗︎](https://www.npmjs.com/package/graphql-ws/v/6.0.7)
    (from `^6.0.0`, in `dependencies`)

- [#9207](https://github.com/ardatan/graphql-mesh/pull/9207)
  [`91e65e3`](https://github.com/ardatan/graphql-mesh/commit/91e65e3faf9c956ef60c24f91b329ee51666fe23)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`dotenv@^17.2.4` ↗︎](https://www.npmjs.com/package/dotenv/v/17.2.4) (from
    `^17.0.0`, in `dependencies`)
- Updated dependencies
  [[`6e3779c`](https://github.com/ardatan/graphql-mesh/commit/6e3779c7672c582e7a53779669300d0f3c8c5d95),
  [`e077ce4`](https://github.com/ardatan/graphql-mesh/commit/e077ce4afbb9b97642f5d14c8f93e1a2c1641b45),
  [`91e65e3`](https://github.com/ardatan/graphql-mesh/commit/91e65e3faf9c956ef60c24f91b329ee51666fe23),
  [`6c65df7`](https://github.com/ardatan/graphql-mesh/commit/6c65df7a99baf36f6c5d07d2bcd14fa2166b4909),
  [`c632d70`](https://github.com/ardatan/graphql-mesh/commit/c632d70d15061cbd906257aba80298665685e361),
  [`a14d9c4`](https://github.com/ardatan/graphql-mesh/commit/a14d9c4186be0f14b01c03f3ff91f5823347f228),
  [`6c65df7`](https://github.com/ardatan/graphql-mesh/commit/6c65df7a99baf36f6c5d07d2bcd14fa2166b4909),
  [`6c65df7`](https://github.com/ardatan/graphql-mesh/commit/6c65df7a99baf36f6c5d07d2bcd14fa2166b4909),
  [`6e3779c`](https://github.com/ardatan/graphql-mesh/commit/6e3779c7672c582e7a53779669300d0f3c8c5d95),
  [`6e3779c`](https://github.com/ardatan/graphql-mesh/commit/6e3779c7672c582e7a53779669300d0f3c8c5d95)]:
  - @graphql-mesh/http@0.106.25
  - @graphql-mesh/include@0.3.22
  - @graphql-mesh/runtime@0.106.24
  - @graphql-mesh/store@0.104.24
  - @graphql-mesh/types@0.104.20
  - @graphql-mesh/utils@0.104.22
  - @graphql-mesh/config@0.108.27

## 0.100.26

### Patch Changes

- Updated dependencies
  [[`03c4735`](https://github.com/ardatan/graphql-mesh/commit/03c4735aad653ebd43d67b592d335bcb4666fbb9)]:
  - @graphql-mesh/runtime@0.106.23
  - @graphql-mesh/config@0.108.26
  - @graphql-mesh/http@0.106.24

## 0.100.25

### Patch Changes

- Updated dependencies
  [[`d61bc96`](https://github.com/ardatan/graphql-mesh/commit/d61bc96b1c0143105251d7b6a6eed60551936274)]:
  - @graphql-mesh/runtime@0.106.22
  - @graphql-mesh/config@0.108.25
  - @graphql-mesh/http@0.106.23
  - @graphql-mesh/utils@0.104.21
  - @graphql-mesh/include@0.3.21
  - @graphql-mesh/store@0.104.23

## 0.100.24

### Patch Changes

- [#9120](https://github.com/ardatan/graphql-mesh/pull/9120)
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^11.0.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.0.0)
    (from `^10.11.0`, in `dependencies`)
- Updated dependencies
  [[`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`3f91b5a`](https://github.com/ardatan/graphql-mesh/commit/3f91b5a5ca6dcb470e0e3897dd96c607f6e358c8),
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`3f91b5a`](https://github.com/ardatan/graphql-mesh/commit/3f91b5a5ca6dcb470e0e3897dd96c607f6e358c8),
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`3f91b5a`](https://github.com/ardatan/graphql-mesh/commit/3f91b5a5ca6dcb470e0e3897dd96c607f6e358c8)]:
  - @graphql-mesh/config@0.108.24
  - @graphql-mesh/cross-helpers@0.4.12
  - @graphql-mesh/http@0.106.22
  - @graphql-mesh/runtime@0.106.21
  - @graphql-mesh/store@0.104.22
  - @graphql-mesh/types@0.104.19
  - @graphql-mesh/utils@0.104.20
  - @graphql-mesh/include@0.3.20

## 0.100.23

### Patch Changes

- [#9115](https://github.com/ardatan/graphql-mesh/pull/9115)
  [`81e31f6`](https://github.com/ardatan/graphql-mesh/commit/81e31f6bbd34b0ec043d818182694740ab1c32a4)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typescript-generic-sdk@^4.1.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-generic-sdk/v/4.1.0)
    (from `^4.0.0`, in `dependencies`)
  - Updated dependency [`ws@^8.19.0` ↗︎](https://www.npmjs.com/package/ws/v/8.19.0) (from `^8.17.1`,
    in `dependencies`)
- Updated dependencies []:
  - @graphql-mesh/runtime@0.106.20
  - @graphql-mesh/utils@0.104.19
  - @graphql-mesh/config@0.108.23
  - @graphql-mesh/http@0.106.21
  - @graphql-mesh/include@0.3.19
  - @graphql-mesh/store@0.104.21

## 0.100.22

### Patch Changes

- [#9094](https://github.com/ardatan/graphql-mesh/pull/9094)
  [`3d12bc1`](https://github.com/ardatan/graphql-mesh/commit/3d12bc1ebb223d3d00c76add906c4c28bd2601fc)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typed-document-node@^6.1.5` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typed-document-node/v/6.1.5)
    (from `^6.1.4`, in `dependencies`)
- Updated dependencies
  [[`3d12bc1`](https://github.com/ardatan/graphql-mesh/commit/3d12bc1ebb223d3d00c76add906c4c28bd2601fc),
  [`3d12bc1`](https://github.com/ardatan/graphql-mesh/commit/3d12bc1ebb223d3d00c76add906c4c28bd2601fc),
  [`6f8bba6`](https://github.com/ardatan/graphql-mesh/commit/6f8bba61d7a9ffdb2c97a18707a68efa56d9fea8)]:
  - @graphql-mesh/config@0.108.22
  - @graphql-mesh/http@0.106.20
  - @graphql-mesh/store@0.104.20

## 0.100.21

### Patch Changes

- [#9027](https://github.com/ardatan/graphql-mesh/pull/9027)
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.11.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.11.0)
    (from `^10.8.0`, in `dependencies`)

- [#9037](https://github.com/ardatan/graphql-mesh/pull/9037)
  [`7c0b01e`](https://github.com/ardatan/graphql-mesh/commit/7c0b01e01b61853feb95ae5b5c4045507c5def1c)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typed-document-node@^6.1.4` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typed-document-node/v/6.1.4)
    (from `^6.1.3`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript@^5.0.6` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/5.0.6)
    (from `^5.0.5`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-operations@^5.0.6` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-operations/v/5.0.6)
    (from `^5.0.5`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-resolvers@^5.1.4` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-resolvers/v/5.1.4)
    (from `^5.1.3`, in `dependencies`)
- Updated dependencies
  [[`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2),
  [`7c0b01e`](https://github.com/ardatan/graphql-mesh/commit/7c0b01e01b61853feb95ae5b5c4045507c5def1c),
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2),
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2),
  [`7c0b01e`](https://github.com/ardatan/graphql-mesh/commit/7c0b01e01b61853feb95ae5b5c4045507c5def1c),
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2),
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2),
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2),
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2)]:
  - @graphql-mesh/config@0.108.21
  - @graphql-mesh/cross-helpers@0.4.11
  - @graphql-mesh/http@0.106.19
  - @graphql-mesh/runtime@0.106.19
  - @graphql-mesh/store@0.104.19
  - @graphql-mesh/types@0.104.18
  - @graphql-mesh/utils@0.104.18
  - @graphql-mesh/include@0.3.18

## 0.100.20

### Patch Changes

- Updated dependencies
  [[`3987b80`](https://github.com/ardatan/graphql-mesh/commit/3987b80a7e8bbeb3fc65360ac6d4a96587cdb4e6),
  [`3987b80`](https://github.com/ardatan/graphql-mesh/commit/3987b80a7e8bbeb3fc65360ac6d4a96587cdb4e6),
  [`3987b80`](https://github.com/ardatan/graphql-mesh/commit/3987b80a7e8bbeb3fc65360ac6d4a96587cdb4e6)]:
  - @graphql-mesh/runtime@0.106.18
  - @graphql-mesh/types@0.104.17
  - @graphql-mesh/utils@0.104.17
  - @graphql-mesh/config@0.108.20
  - @graphql-mesh/http@0.106.18
  - @graphql-mesh/store@0.104.18
  - @graphql-mesh/include@0.3.17

## 0.100.19

### Patch Changes

- [#8988](https://github.com/ardatan/graphql-mesh/pull/8988)
  [`123ad56`](https://github.com/ardatan/graphql-mesh/commit/123ad567d0ab84b7a6f7f47669c7fb172b239b00)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`json-bigint-patch@^0.0.9` ↗︎](https://www.npmjs.com/package/json-bigint-patch/v/0.0.9) (from
    `^0.0.8`, in `dependencies`)
- Updated dependencies
  [[`da07ed0`](https://github.com/ardatan/graphql-mesh/commit/da07ed0ffd6d1637d86229f389a394ca3f7270f2),
  [`c9af42d`](https://github.com/ardatan/graphql-mesh/commit/c9af42d8be4a9009d2bd7fdbb7608d9904afb6f9)]:
  - @graphql-mesh/store@0.104.17
  - @graphql-mesh/config@0.108.19

## 0.100.18

### Patch Changes

- Updated dependencies
  [[`e920bb2`](https://github.com/ardatan/graphql-mesh/commit/e920bb238e7a793cdf6228ffc9089ec2f407cdb6),
  [`bb42d37`](https://github.com/ardatan/graphql-mesh/commit/bb42d37196e37c18289699db1a57aa3efd9a8a88),
  [`bb42d37`](https://github.com/ardatan/graphql-mesh/commit/bb42d37196e37c18289699db1a57aa3efd9a8a88)]:
  - @graphql-mesh/store@0.104.16
  - @graphql-mesh/types@0.104.16
  - @graphql-mesh/config@0.108.18
  - @graphql-mesh/http@0.106.17
  - @graphql-mesh/runtime@0.106.17
  - @graphql-mesh/utils@0.104.16
  - @graphql-mesh/include@0.3.16

## 0.100.17

### Patch Changes

- Updated dependencies
  [[`322cebf`](https://github.com/ardatan/graphql-mesh/commit/322cebfb87f7cd8b8d0cd2e92fcf87f80d5ddd84)]:
  - @graphql-mesh/runtime@0.106.16
  - @graphql-mesh/config@0.108.17
  - @graphql-mesh/http@0.106.16

## 0.100.16

### Patch Changes

- Updated dependencies
  [[`b077f20`](https://github.com/ardatan/graphql-mesh/commit/b077f2014379934deee9803adbed754926550098)]:
  - @graphql-mesh/types@0.104.15
  - @graphql-mesh/config@0.108.16
  - @graphql-mesh/http@0.106.15
  - @graphql-mesh/runtime@0.106.15
  - @graphql-mesh/store@0.104.15
  - @graphql-mesh/utils@0.104.15
  - @graphql-mesh/include@0.3.15

## 0.100.15

### Patch Changes

- Updated dependencies
  [[`1db3c6b`](https://github.com/ardatan/graphql-mesh/commit/1db3c6bc7e1b88e246b4e27562072312ea2bd266)]:
  - @graphql-mesh/types@0.104.14
  - @graphql-mesh/config@0.108.15
  - @graphql-mesh/http@0.106.14
  - @graphql-mesh/runtime@0.106.14
  - @graphql-mesh/store@0.104.14
  - @graphql-mesh/utils@0.104.14
  - @graphql-mesh/include@0.3.14

## 0.100.14

### Patch Changes

- [#8684](https://github.com/ardatan/graphql-mesh/pull/8684)
  [`b6d7fd0`](https://github.com/ardatan/graphql-mesh/commit/b6d7fd033d7328f322bbf4eca11bec14730d004b)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`dotenv@^17.0.0` ↗︎](https://www.npmjs.com/package/dotenv/v/17.0.0) (from
    `^16.0.3`, in `dependencies`)

- [#8749](https://github.com/ardatan/graphql-mesh/pull/8749)
  [`fe339fa`](https://github.com/ardatan/graphql-mesh/commit/fe339fa0a652b5e723afab9e7a3c4a5cb11a44d2)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/core@^5.0.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/core/v/5.0.0)
    (from `^4.0.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typed-document-node@^6.0.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typed-document-node/v/6.0.0)
    (from `^5.0.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript@^5.0.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/5.0.0)
    (from `^4.0.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-generic-sdk@^4.0.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-generic-sdk/v/4.0.0)
    (from `^3.1.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-operations@^5.0.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-operations/v/5.0.0)
    (from `^4.0.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-resolvers@^5.0.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-resolvers/v/5.0.0)
    (from `^4.0.0`, in `dependencies`)
- Updated dependencies
  [[`e4204ad`](https://github.com/ardatan/graphql-mesh/commit/e4204ad7ac39a247ee5ae0da18f2051e543ba1fb),
  [`b6d7fd0`](https://github.com/ardatan/graphql-mesh/commit/b6d7fd033d7328f322bbf4eca11bec14730d004b),
  [`dfc6bc1`](https://github.com/ardatan/graphql-mesh/commit/dfc6bc10769092e6e44bf93a516f8d4e3dd1c681),
  [`e4204ad`](https://github.com/ardatan/graphql-mesh/commit/e4204ad7ac39a247ee5ae0da18f2051e543ba1fb),
  [`dfc6bc1`](https://github.com/ardatan/graphql-mesh/commit/dfc6bc10769092e6e44bf93a516f8d4e3dd1c681),
  [`dfc6bc1`](https://github.com/ardatan/graphql-mesh/commit/dfc6bc10769092e6e44bf93a516f8d4e3dd1c681),
  [`865b000`](https://github.com/ardatan/graphql-mesh/commit/865b000024850b1d98fe39244e8eb432e4c04d38)]:
  - @graphql-mesh/config@0.108.14
  - @graphql-mesh/include@0.3.13
  - @graphql-mesh/runtime@0.106.13
  - @graphql-mesh/types@0.104.13
  - @graphql-mesh/utils@0.104.13
  - @graphql-mesh/http@0.106.13
  - @graphql-mesh/store@0.104.13

## 0.100.13

### Patch Changes

- Updated dependencies
  [[`ffec6e7`](https://github.com/ardatan/graphql-mesh/commit/ffec6e7ae007b7019a895d4dbee79177a4a0a13e)]:
  - @graphql-mesh/utils@0.104.12
  - @graphql-mesh/include@0.3.12
  - @graphql-mesh/config@0.108.13
  - @graphql-mesh/http@0.106.12
  - @graphql-mesh/runtime@0.106.12
  - @graphql-mesh/store@0.104.12
  - @graphql-mesh/types@0.104.12

## 0.100.12

### Patch Changes

- Updated dependencies
  [[`d61faf0`](https://github.com/ardatan/graphql-mesh/commit/d61faf0370969cbd83acf04f4ca2f1c9253cc0e7)]:
  - @graphql-mesh/utils@0.104.11
  - @graphql-mesh/include@0.3.11
  - @graphql-mesh/config@0.108.12
  - @graphql-mesh/http@0.106.11
  - @graphql-mesh/runtime@0.106.11
  - @graphql-mesh/store@0.104.11
  - @graphql-mesh/types@0.104.11

## 0.100.11

### Patch Changes

- Updated dependencies
  [[`7852ccd`](https://github.com/ardatan/graphql-mesh/commit/7852ccde178e590740d533fcfc29dd1f74a91859),
  [`7852ccd`](https://github.com/ardatan/graphql-mesh/commit/7852ccde178e590740d533fcfc29dd1f74a91859)]:
  - @graphql-mesh/utils@0.104.10
  - @graphql-mesh/include@0.3.10
  - @graphql-mesh/config@0.108.11
  - @graphql-mesh/http@0.106.10
  - @graphql-mesh/runtime@0.106.10
  - @graphql-mesh/store@0.104.10
  - @graphql-mesh/types@0.104.10

## 0.100.10

### Patch Changes

- Updated dependencies
  [[`0c18fe1`](https://github.com/ardatan/graphql-mesh/commit/0c18fe12b1d92af006e945b19e9207cb16a1ee7e)]:
  - @graphql-mesh/config@0.108.10
  - @graphql-mesh/types@0.104.9
  - @graphql-mesh/utils@0.104.9
  - @graphql-mesh/http@0.106.9
  - @graphql-mesh/runtime@0.106.9
  - @graphql-mesh/store@0.104.9
  - @graphql-mesh/include@0.3.9

## 0.100.9

### Patch Changes

- Updated dependencies
  [[`fb6e935`](https://github.com/ardatan/graphql-mesh/commit/fb6e935c059d1508f60c7e1105df865a76aeec07),
  [`fb6e935`](https://github.com/ardatan/graphql-mesh/commit/fb6e935c059d1508f60c7e1105df865a76aeec07),
  [`fb6e935`](https://github.com/ardatan/graphql-mesh/commit/fb6e935c059d1508f60c7e1105df865a76aeec07)]:
  - @graphql-mesh/types@0.104.8
  - @graphql-mesh/utils@0.104.8
  - @graphql-mesh/config@0.108.9
  - @graphql-mesh/http@0.106.8
  - @graphql-mesh/runtime@0.106.8
  - @graphql-mesh/store@0.104.8
  - @graphql-mesh/include@0.3.8

## 0.100.8

### Patch Changes

- Updated dependencies
  [[`f76c07f`](https://github.com/ardatan/graphql-mesh/commit/f76c07f2bdd47f8a2593eb74b77a9e1a518afeb0),
  [`c37c23b`](https://github.com/ardatan/graphql-mesh/commit/c37c23bae7f95ea4580b66c57c7e160a485614cf)]:
  - @graphql-mesh/runtime@0.106.7
  - @graphql-mesh/types@0.104.7
  - @graphql-mesh/utils@0.104.7
  - @graphql-mesh/config@0.108.8
  - @graphql-mesh/http@0.106.7
  - @graphql-mesh/store@0.104.7
  - @graphql-mesh/include@0.3.7

## 0.100.7

### Patch Changes

- Updated dependencies
  [[`e2666bc`](https://github.com/ardatan/graphql-mesh/commit/e2666bc151e63f319fe65d2f3e18bdfe1e305b2a)]:
  - @graphql-mesh/utils@0.104.6
  - @graphql-mesh/include@0.3.6
  - @graphql-mesh/config@0.108.7
  - @graphql-mesh/http@0.106.6
  - @graphql-mesh/runtime@0.106.6
  - @graphql-mesh/store@0.104.6
  - @graphql-mesh/types@0.104.6

## 0.100.6

### Patch Changes

- Updated dependencies
  [[`9d61d75`](https://github.com/ardatan/graphql-mesh/commit/9d61d75c462a577b5fa4fe3285370abb6ea064c8)]:
  - @graphql-mesh/utils@0.104.5
  - @graphql-mesh/include@0.3.5
  - @graphql-mesh/config@0.108.6
  - @graphql-mesh/http@0.106.5
  - @graphql-mesh/runtime@0.106.5
  - @graphql-mesh/store@0.104.5
  - @graphql-mesh/types@0.104.5

## 0.100.5

### Patch Changes

- Updated dependencies
  [[`6b4c546`](https://github.com/ardatan/graphql-mesh/commit/6b4c5467285d502940316eb430c292e52fb928f2)]:
  - @graphql-mesh/types@0.104.4
  - @graphql-mesh/config@0.108.5
  - @graphql-mesh/http@0.106.4
  - @graphql-mesh/runtime@0.106.4
  - @graphql-mesh/store@0.104.4
  - @graphql-mesh/utils@0.104.4
  - @graphql-mesh/include@0.3.4

## 0.100.4

### Patch Changes

- Updated dependencies
  [[`0af3d0c`](https://github.com/ardatan/graphql-mesh/commit/0af3d0c77a0226b4f2339ba46012b3e00c13e65c),
  [`0af3d0c`](https://github.com/ardatan/graphql-mesh/commit/0af3d0c77a0226b4f2339ba46012b3e00c13e65c),
  [`0af3d0c`](https://github.com/ardatan/graphql-mesh/commit/0af3d0c77a0226b4f2339ba46012b3e00c13e65c),
  [`0af3d0c`](https://github.com/ardatan/graphql-mesh/commit/0af3d0c77a0226b4f2339ba46012b3e00c13e65c),
  [`0af3d0c`](https://github.com/ardatan/graphql-mesh/commit/0af3d0c77a0226b4f2339ba46012b3e00c13e65c)]:
  - @graphql-mesh/config@0.108.4
  - @graphql-mesh/http@0.106.3
  - @graphql-mesh/runtime@0.106.3
  - @graphql-mesh/utils@0.104.3
  - @graphql-mesh/include@0.3.3
  - @graphql-mesh/store@0.104.3
  - @graphql-mesh/types@0.104.3

## 0.100.3

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/config@0.108.3

## 0.100.2

### Patch Changes

- Updated dependencies
  [[`1b5d072`](https://github.com/ardatan/graphql-mesh/commit/1b5d07211e2e67bc939f1def3d19c45a7a4eb28b)]:
  - @graphql-mesh/utils@0.104.2
  - @graphql-mesh/include@0.3.2
  - @graphql-mesh/config@0.108.2
  - @graphql-mesh/http@0.106.2
  - @graphql-mesh/runtime@0.106.2
  - @graphql-mesh/store@0.104.2
  - @graphql-mesh/types@0.104.2

## 0.100.1

### Patch Changes

- Updated dependencies
  [[`b6c083c`](https://github.com/ardatan/graphql-mesh/commit/b6c083ce9e9305874cf847246fefda3fe068e8b4),
  [`f416982`](https://github.com/ardatan/graphql-mesh/commit/f4169823bce2abf093bd53249d1d1208ea459a5d)]:
  - @graphql-mesh/utils@0.104.1
  - @graphql-mesh/include@0.3.1
  - @graphql-mesh/config@0.108.1
  - @graphql-mesh/http@0.106.1
  - @graphql-mesh/runtime@0.106.1
  - @graphql-mesh/store@0.104.1
  - @graphql-mesh/types@0.104.1

## 0.100.0

### Patch Changes

- Updated dependencies
  [[`15555aa`](https://github.com/ardatan/graphql-mesh/commit/15555aaa6e2704dd27428ac7a80d5075181d6f30),
  [`4528794`](https://github.com/ardatan/graphql-mesh/commit/45287948dbfbe07c3f60f9c36253099c549207d9),
  [`4528794`](https://github.com/ardatan/graphql-mesh/commit/45287948dbfbe07c3f60f9c36253099c549207d9)]:
  - @graphql-mesh/http@0.106.0
  - @graphql-mesh/utils@0.104.0
  - @graphql-mesh/include@0.3.0
  - @graphql-mesh/config@0.108.0
  - @graphql-mesh/runtime@0.106.0
  - @graphql-mesh/store@0.104.0
  - @graphql-mesh/types@0.104.0

## 0.99.2

### Patch Changes

- Updated dependencies
  [[`903124f`](https://github.com/ardatan/graphql-mesh/commit/903124f8245a518aac50ef8d0eff2fef01a206f2)]:
  - @graphql-mesh/utils@0.103.21
  - @graphql-mesh/include@0.2.20
  - @graphql-mesh/config@0.107.2
  - @graphql-mesh/http@0.105.23
  - @graphql-mesh/runtime@0.105.23
  - @graphql-mesh/store@0.103.21
  - @graphql-mesh/types@0.103.21

## 0.99.1

### Patch Changes

- [#8431](https://github.com/ardatan/graphql-mesh/pull/8431)
  [`3f5e0a1`](https://github.com/ardatan/graphql-mesh/commit/3f5e0a13c8a07bd68ec19e4da94f34030cc7d3dc)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Added dependency
    [`@whatwg-node/promise-helpers@^1.0.0` ↗︎](https://www.npmjs.com/package/@whatwg-node/promise-helpers/v/1.0.0)
    (to `dependencies`)
- Updated dependencies
  [[`3f5e0a1`](https://github.com/ardatan/graphql-mesh/commit/3f5e0a13c8a07bd68ec19e4da94f34030cc7d3dc),
  [`3f5e0a1`](https://github.com/ardatan/graphql-mesh/commit/3f5e0a13c8a07bd68ec19e4da94f34030cc7d3dc)]:
  - @graphql-mesh/runtime@0.105.22
  - @graphql-mesh/utils@0.103.20
  - @graphql-mesh/config@0.107.1
  - @graphql-mesh/http@0.105.22
  - @graphql-mesh/include@0.2.19
  - @graphql-mesh/store@0.103.20
  - @graphql-mesh/types@0.103.20

## 0.99.0

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/config@0.107.0

## 0.98.27

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/config@0.106.27

## 0.98.26

### Patch Changes

- Updated dependencies
  [[`d9cf1d3`](https://github.com/ardatan/graphql-mesh/commit/d9cf1d389c6d685a9d6cc50ff4be03380fd085f1)]:
  - @graphql-mesh/types@0.103.19
  - @graphql-mesh/config@0.106.26
  - @graphql-mesh/http@0.105.21
  - @graphql-mesh/runtime@0.105.21
  - @graphql-mesh/store@0.103.19
  - @graphql-mesh/utils@0.103.19
  - @graphql-mesh/include@0.2.18

## 0.98.25

### Patch Changes

- [#8409](https://github.com/ardatan/graphql-mesh/pull/8409)
  [`ab0863b`](https://github.com/ardatan/graphql-mesh/commit/ab0863ba367552e4b1ced1063ae7cb3a5f81b3b2)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Added dependency [`graphql-tag@^2.12.6` ↗︎](https://www.npmjs.com/package/graphql-tag/v/2.12.6)
    (to `dependencies`)
- Updated dependencies
  [[`ab0863b`](https://github.com/ardatan/graphql-mesh/commit/ab0863ba367552e4b1ced1063ae7cb3a5f81b3b2),
  [`ab0863b`](https://github.com/ardatan/graphql-mesh/commit/ab0863ba367552e4b1ced1063ae7cb3a5f81b3b2),
  [`ab0863b`](https://github.com/ardatan/graphql-mesh/commit/ab0863ba367552e4b1ced1063ae7cb3a5f81b3b2),
  [`ab0863b`](https://github.com/ardatan/graphql-mesh/commit/ab0863ba367552e4b1ced1063ae7cb3a5f81b3b2),
  [`ab0863b`](https://github.com/ardatan/graphql-mesh/commit/ab0863ba367552e4b1ced1063ae7cb3a5f81b3b2)]:
  - @graphql-mesh/config@0.106.25
  - @graphql-mesh/http@0.105.20
  - @graphql-mesh/include@0.2.17
  - @graphql-mesh/runtime@0.105.20
  - @graphql-mesh/utils@0.103.18
  - @graphql-mesh/store@0.103.18
  - @graphql-mesh/types@0.103.18

## 0.98.24

### Patch Changes

- Updated dependencies
  [[`acde564`](https://github.com/ardatan/graphql-mesh/commit/acde564bdc697115a3f5fe672eabeb38701af79d)]:
  - @graphql-mesh/runtime@0.105.19
  - @graphql-mesh/config@0.106.24
  - @graphql-mesh/http@0.105.19

## 0.98.23

### Patch Changes

- Updated dependencies
  [[`eee582a`](https://github.com/ardatan/graphql-mesh/commit/eee582a4cf78d8f7b0e303b522e6a97bd0ad4f2a)]:
  - @graphql-mesh/utils@0.103.17
  - @graphql-mesh/include@0.2.16
  - @graphql-mesh/config@0.106.23
  - @graphql-mesh/http@0.105.18
  - @graphql-mesh/runtime@0.105.18
  - @graphql-mesh/store@0.103.17
  - @graphql-mesh/types@0.103.17

## 0.98.22

### Patch Changes

- [#8375](https://github.com/ardatan/graphql-mesh/pull/8375)
  [`b44f8b7`](https://github.com/ardatan/graphql-mesh/commit/b44f8b7a413c8adb213b22fb8a243ca6aa06d2bd)
  Thanks [@ardatan](https://github.com/ardatan)! - More clear key-value pairs in the logs

- Updated dependencies
  [[`b44f8b7`](https://github.com/ardatan/graphql-mesh/commit/b44f8b7a413c8adb213b22fb8a243ca6aa06d2bd)]:
  - @graphql-mesh/runtime@0.105.17
  - @graphql-mesh/config@0.106.22
  - @graphql-mesh/types@0.103.16
  - @graphql-mesh/utils@0.103.16
  - @graphql-mesh/http@0.105.17
  - @graphql-mesh/store@0.103.16
  - @graphql-mesh/include@0.2.15

## 0.98.21

### Patch Changes

- Updated dependencies
  [[`b5c05c4`](https://github.com/ardatan/graphql-mesh/commit/b5c05c4c5862525c76d69e8c166e71378f69bda0)]:
  - @graphql-mesh/types@0.103.15
  - @graphql-mesh/config@0.106.21
  - @graphql-mesh/http@0.105.16
  - @graphql-mesh/runtime@0.105.16
  - @graphql-mesh/store@0.103.15
  - @graphql-mesh/utils@0.103.15
  - @graphql-mesh/include@0.2.14

## 0.98.20

### Patch Changes

- Updated dependencies
  [[`fc44a1e`](https://github.com/ardatan/graphql-mesh/commit/fc44a1e66c8bc8f27dc7e5e642031d17d75c0db8)]:
  - @graphql-mesh/types@0.103.14
  - @graphql-mesh/config@0.106.20
  - @graphql-mesh/http@0.105.15
  - @graphql-mesh/runtime@0.105.15
  - @graphql-mesh/store@0.103.14
  - @graphql-mesh/utils@0.103.14
  - @graphql-mesh/include@0.2.13

## 0.98.19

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
  - @graphql-mesh/config@0.106.19
  - @graphql-mesh/cross-helpers@0.4.10
  - @graphql-mesh/http@0.105.14
  - @graphql-mesh/runtime@0.105.14
  - @graphql-mesh/store@0.103.13
  - @graphql-mesh/types@0.103.13
  - @graphql-mesh/utils@0.103.13
  - @graphql-mesh/include@0.2.12

## 0.98.18

### Patch Changes

- [#8272](https://github.com/ardatan/graphql-mesh/pull/8272)
  [`25d9ea7`](https://github.com/ardatan/graphql-mesh/commit/25d9ea7fdd22c30425b9364237702a2a3e263e83)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`graphql-ws@^6.0.0` ↗︎](https://www.npmjs.com/package/graphql-ws/v/6.0.0)
    (from `^5.12.1`, in `dependencies`)
- Updated dependencies
  [[`5180b06`](https://github.com/ardatan/graphql-mesh/commit/5180b068568042e764558a19194b8bae69354fe2),
  [`5180b06`](https://github.com/ardatan/graphql-mesh/commit/5180b068568042e764558a19194b8bae69354fe2),
  [`c54e361`](https://github.com/ardatan/graphql-mesh/commit/c54e36110256541e03380b0d537085848169116b)]:
  - @graphql-mesh/runtime@0.105.13
  - @graphql-mesh/utils@0.103.12
  - @graphql-mesh/types@0.103.12
  - @graphql-mesh/config@0.106.18
  - @graphql-mesh/http@0.105.13
  - @graphql-mesh/include@0.2.11
  - @graphql-mesh/store@0.103.12

## 0.98.17

### Patch Changes

- Updated dependencies
  [[`3fc1f3e`](https://github.com/ardatan/graphql-mesh/commit/3fc1f3e046c02107d7fecf367756c7196fbe6ce1),
  [`4011203`](https://github.com/ardatan/graphql-mesh/commit/40112034a2e248eda94883a39a3f8682189f4288)]:
  - @graphql-mesh/types@0.103.11
  - @graphql-mesh/utils@0.103.11
  - @graphql-mesh/config@0.106.17
  - @graphql-mesh/http@0.105.12
  - @graphql-mesh/runtime@0.105.12
  - @graphql-mesh/store@0.103.11
  - @graphql-mesh/include@0.2.10

## 0.98.16

### Patch Changes

- Updated dependencies
  [[`36dc08b`](https://github.com/ardatan/graphql-mesh/commit/36dc08b0fd06a65301d3b10b3403cd90e40f5ee1)]:
  - @graphql-mesh/runtime@0.105.11
  - @graphql-mesh/config@0.106.16
  - @graphql-mesh/http@0.105.11

## 0.98.15

### Patch Changes

- Updated dependencies
  [[`b750a41`](https://github.com/ardatan/graphql-mesh/commit/b750a410c082d64a04f21023790f2ff2c46f5eb9)]:
  - @graphql-mesh/utils@0.103.10
  - @graphql-mesh/include@0.2.9
  - @graphql-mesh/config@0.106.15
  - @graphql-mesh/http@0.105.10
  - @graphql-mesh/runtime@0.105.10
  - @graphql-mesh/store@0.103.10
  - @graphql-mesh/types@0.103.10

## 0.98.14

### Patch Changes

- Updated dependencies
  [[`6991fe3`](https://github.com/ardatan/graphql-mesh/commit/6991fe321181dba401e081d26d268e1d2d346ed6)]:
  - @graphql-mesh/config@0.106.14

## 0.98.13

### Patch Changes

- Updated dependencies
  [[`10ba2c4`](https://github.com/ardatan/graphql-mesh/commit/10ba2c42549dacff9c4e6be87ee50b608be62ddc)]:
  - @graphql-mesh/config@0.106.13
  - @graphql-mesh/utils@0.103.9
  - @graphql-mesh/include@0.2.8
  - @graphql-mesh/http@0.105.9
  - @graphql-mesh/runtime@0.105.9
  - @graphql-mesh/store@0.103.9
  - @graphql-mesh/types@0.103.9

## 0.98.12

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/config@0.106.12

## 0.98.11

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/config@0.106.11

## 0.98.10

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/config@0.106.10

## 0.98.9

### Patch Changes

- [#8082](https://github.com/ardatan/graphql-mesh/pull/8082)
  [`93fb364`](https://github.com/ardatan/graphql-mesh/commit/93fb3643d90c52084725d79b586ace8ecd570911)
  Thanks [@ardatan](https://github.com/ardatan)! - Import enhancements

- Updated dependencies
  [[`93fb364`](https://github.com/ardatan/graphql-mesh/commit/93fb3643d90c52084725d79b586ace8ecd570911)]:
  - @graphql-mesh/config@0.106.9
  - @graphql-mesh/include@0.2.7
  - @graphql-mesh/runtime@0.105.8
  - @graphql-mesh/utils@0.103.8
  - @graphql-mesh/http@0.105.8
  - @graphql-mesh/store@0.103.8
  - @graphql-mesh/types@0.103.8

## 0.98.8

### Patch Changes

- Updated dependencies
  [[`c2349ef`](https://github.com/ardatan/graphql-mesh/commit/c2349ef8029b2e555e9dc8afc1b0ee436ba4d85e),
  [`e82d900`](https://github.com/ardatan/graphql-mesh/commit/e82d900361e539eb39afed2a328339df92551419)]:
  - @graphql-mesh/store@0.103.7
  - @graphql-mesh/config@0.106.8
  - @graphql-mesh/types@0.103.7
  - @graphql-mesh/http@0.105.7
  - @graphql-mesh/runtime@0.105.7
  - @graphql-mesh/utils@0.103.7
  - @graphql-mesh/include@0.2.6

## 0.98.7

### Patch Changes

- Updated dependencies
  [[`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9),
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9),
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9),
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9),
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9),
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9),
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9)]:
  - @graphql-mesh/config@0.106.7
  - @graphql-mesh/cross-helpers@0.4.9
  - @graphql-mesh/http@0.105.6
  - @graphql-mesh/runtime@0.105.6
  - @graphql-mesh/store@0.103.6
  - @graphql-mesh/types@0.103.6
  - @graphql-mesh/utils@0.103.6
  - @graphql-mesh/include@0.2.5

## 0.98.6

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/config@0.106.6

## 0.98.5

### Patch Changes

- [#8007](https://github.com/ardatan/graphql-mesh/pull/8007)
  [`9f9f6fe`](https://github.com/ardatan/graphql-mesh/commit/9f9f6fe61c74eaa6572866eddd97c348307107a8)
  Thanks [@ardatan](https://github.com/ardatan)! - Improvements on imports

- Updated dependencies
  [[`9f9f6fe`](https://github.com/ardatan/graphql-mesh/commit/9f9f6fe61c74eaa6572866eddd97c348307107a8),
  [`9f9f6fe`](https://github.com/ardatan/graphql-mesh/commit/9f9f6fe61c74eaa6572866eddd97c348307107a8),
  [`9f9f6fe`](https://github.com/ardatan/graphql-mesh/commit/9f9f6fe61c74eaa6572866eddd97c348307107a8)]:
  - @graphql-mesh/include@0.2.4
  - @graphql-mesh/utils@0.103.5
  - @graphql-mesh/config@0.106.5
  - @graphql-mesh/http@0.105.5
  - @graphql-mesh/runtime@0.105.5
  - @graphql-mesh/store@0.103.5
  - @graphql-mesh/types@0.103.5

## 0.98.4

### Patch Changes

- Updated dependencies
  [[`8fcfe3f`](https://github.com/ardatan/graphql-mesh/commit/8fcfe3f78a0be53e3b474231bfe7ee0594e54f91)]:
  - @graphql-mesh/types@0.103.4
  - @graphql-mesh/config@0.106.4
  - @graphql-mesh/http@0.105.4
  - @graphql-mesh/runtime@0.105.4
  - @graphql-mesh/store@0.103.4
  - @graphql-mesh/utils@0.103.4

## 0.98.3

### Patch Changes

- Updated dependencies
  [[`6360755`](https://github.com/ardatan/graphql-mesh/commit/63607552017ed462c0555ad2e2ec6466c10d7ae4)]:
  - @graphql-mesh/runtime@0.105.3
  - @graphql-mesh/utils@0.103.3
  - @graphql-mesh/config@0.106.3
  - @graphql-mesh/http@0.105.3
  - @graphql-mesh/store@0.103.3
  - @graphql-mesh/types@0.103.3

## 0.98.2

### Patch Changes

- Updated dependencies
  [[`bfd8929`](https://github.com/ardatan/graphql-mesh/commit/bfd89297b0fe4dbdd0fecff8c35c316e874b9a56)]:
  - @graphql-mesh/runtime@0.105.2
  - @graphql-mesh/utils@0.103.2
  - @graphql-mesh/config@0.106.2
  - @graphql-mesh/http@0.105.2
  - @graphql-mesh/store@0.103.2
  - @graphql-mesh/types@0.103.2

## 0.98.1

### Patch Changes

- [#7978](https://github.com/ardatan/graphql-mesh/pull/7978)
  [`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.6.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.6.0)
    (from `^10.5.5`, in `dependencies`)
- Updated dependencies
  [[`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac),
  [`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac),
  [`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac),
  [`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac),
  [`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac),
  [`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac),
  [`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac)]:
  - @graphql-mesh/config@0.106.1
  - @graphql-mesh/cross-helpers@0.4.8
  - @graphql-mesh/http@0.105.1
  - @graphql-mesh/runtime@0.105.1
  - @graphql-mesh/store@0.103.1
  - @graphql-mesh/types@0.103.1
  - @graphql-mesh/utils@0.103.1

## 0.98.0

### Patch Changes

- Updated dependencies
  [[`0e49907`](https://github.com/ardatan/graphql-mesh/commit/0e49907cf19d91fe40c28237aa79bd55742b371f),
  [`9873b33`](https://github.com/ardatan/graphql-mesh/commit/9873b33f0cc6c3b3a3c3dc1a0a1cb18c827b8722)]:
  - @graphql-mesh/utils@0.103.0
  - @graphql-mesh/config@0.106.0
  - @graphql-mesh/http@0.105.0
  - @graphql-mesh/runtime@0.105.0
  - @graphql-mesh/store@0.103.0
  - @graphql-mesh/types@0.103.0

## 0.97.2

### Patch Changes

- Updated dependencies
  [[`fcf18fb`](https://github.com/ardatan/graphql-mesh/commit/fcf18fb79cc5091c15d5d0fd37e7519dbd069c56)]:
  - @graphql-mesh/store@0.102.13
  - @graphql-mesh/config@0.105.2
  - @graphql-mesh/types@0.102.13
  - @graphql-mesh/http@0.104.2
  - @graphql-mesh/runtime@0.104.2
  - @graphql-mesh/utils@0.102.13

## 0.97.1

### Patch Changes

- Updated dependencies
  [[`eee53b9`](https://github.com/ardatan/graphql-mesh/commit/eee53b9f455653166c39bca627b3261fbefe4eb7),
  [`eee53b9`](https://github.com/ardatan/graphql-mesh/commit/eee53b9f455653166c39bca627b3261fbefe4eb7),
  [`eee53b9`](https://github.com/ardatan/graphql-mesh/commit/eee53b9f455653166c39bca627b3261fbefe4eb7)]:
  - @graphql-mesh/config@0.105.1
  - @graphql-mesh/runtime@0.104.1
  - @graphql-mesh/utils@0.102.12
  - @graphql-mesh/http@0.104.1
  - @graphql-mesh/store@0.102.12
  - @graphql-mesh/types@0.102.12

## 0.97.0

### Minor Changes

- [#7887](https://github.com/ardatan/graphql-mesh/pull/7887)
  [`ac82d44`](https://github.com/ardatan/graphql-mesh/commit/ac82d4437b3fafd6eafb21d5470cc6bae8b7b482)
  Thanks [@ardatan](https://github.com/ardatan)! - Relax runtime and CLI packages, remove
  node-libcurl and uWebSockets

### Patch Changes

- [#7887](https://github.com/ardatan/graphql-mesh/pull/7887)
  [`ac82d44`](https://github.com/ardatan/graphql-mesh/commit/ac82d4437b3fafd6eafb21d5470cc6bae8b7b482)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Removed dependency
    [`node-libcurl@npm:@ardatan/node-libcurl@^4.0.2` ↗︎](https://www.npmjs.com/package/node-libcurl/v/4.0.2)
    (from `dependencies`)
- Updated dependencies
  [[`ac82d44`](https://github.com/ardatan/graphql-mesh/commit/ac82d4437b3fafd6eafb21d5470cc6bae8b7b482)]:
  - @graphql-mesh/runtime@0.104.0
  - @graphql-mesh/config@0.105.0
  - @graphql-mesh/http@0.104.0

## 0.96.12

### Patch Changes

- Updated dependencies
  [[`4da6db4`](https://github.com/ardatan/graphql-mesh/commit/4da6db4c8eb570b7bdd3a2de0b026a8fff1a20b2)]:
  - @graphql-mesh/include@0.2.3

## 0.96.11

### Patch Changes

- [`e7d48d4`](https://github.com/ardatan/graphql-mesh/commit/e7d48d4299143a1ad078cf94d5dbcb65baaaec54)
  Thanks [@ardatan](https://github.com/ardatan)! - Fix ESM build

## 0.96.10

### Patch Changes

- Updated dependencies
  [[`de41fc2`](https://github.com/ardatan/graphql-mesh/commit/de41fc2932433f8da35b9de9492720e6c8c100af),
  [`de41fc2`](https://github.com/ardatan/graphql-mesh/commit/de41fc2932433f8da35b9de9492720e6c8c100af),
  [`de41fc2`](https://github.com/ardatan/graphql-mesh/commit/de41fc2932433f8da35b9de9492720e6c8c100af)]:
  - @graphql-mesh/runtime@0.103.12
  - @graphql-mesh/types@0.102.11
  - @graphql-mesh/utils@0.102.11
  - @graphql-mesh/config@0.104.12
  - @graphql-mesh/http@0.103.12
  - @graphql-mesh/store@0.102.11

## 0.96.9

### Patch Changes

- Updated dependencies
  [[`997b81c`](https://github.com/ardatan/graphql-mesh/commit/997b81c8a5d28508057806b4f16eecc5b713cf71),
  [`997b81c`](https://github.com/ardatan/graphql-mesh/commit/997b81c8a5d28508057806b4f16eecc5b713cf71),
  [`997b81c`](https://github.com/ardatan/graphql-mesh/commit/997b81c8a5d28508057806b4f16eecc5b713cf71)]:
  - @graphql-mesh/runtime@0.103.11
  - @graphql-mesh/types@0.102.10
  - @graphql-mesh/utils@0.102.10
  - @graphql-mesh/config@0.104.11
  - @graphql-mesh/http@0.103.11
  - @graphql-mesh/store@0.102.10

## 0.96.8

### Patch Changes

- Updated dependencies
  [[`fad4d27`](https://github.com/ardatan/graphql-mesh/commit/fad4d27bfebb80a374c2041b86ffab509845effe)]:
  - @graphql-mesh/config@0.104.10
  - @graphql-mesh/utils@0.102.9
  - @graphql-mesh/http@0.103.10
  - @graphql-mesh/runtime@0.103.10
  - @graphql-mesh/store@0.102.9
  - @graphql-mesh/types@0.102.9

## 0.96.7

### Patch Changes

- Updated dependencies
  [[`518c42c`](https://github.com/ardatan/graphql-mesh/commit/518c42c5a2bee00e224df95c2beb758a28d1323c),
  [`359da22`](https://github.com/ardatan/graphql-mesh/commit/359da22a9785fbea4402b282a4104ff14697cc45),
  [`518c42c`](https://github.com/ardatan/graphql-mesh/commit/518c42c5a2bee00e224df95c2beb758a28d1323c),
  [`518c42c`](https://github.com/ardatan/graphql-mesh/commit/518c42c5a2bee00e224df95c2beb758a28d1323c)]:
  - @graphql-mesh/runtime@0.103.9
  - @graphql-mesh/types@0.102.8
  - @graphql-mesh/utils@0.102.8
  - @graphql-mesh/config@0.104.9
  - @graphql-mesh/http@0.103.9
  - @graphql-mesh/store@0.102.8

## 0.96.6

### Patch Changes

- [#7781](https://github.com/ardatan/graphql-mesh/pull/7781)
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.5.5` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.5.5)
    (from `^10.5.3`, in `dependencies`)
- Updated dependencies
  [[`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be),
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be),
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be),
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be),
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be),
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be),
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be)]:
  - @graphql-mesh/config@0.104.8
  - @graphql-mesh/cross-helpers@0.4.7
  - @graphql-mesh/http@0.103.8
  - @graphql-mesh/runtime@0.103.8
  - @graphql-mesh/store@0.102.7
  - @graphql-mesh/types@0.102.7
  - @graphql-mesh/utils@0.102.7

## 0.96.5

### Patch Changes

- [`900e84c`](https://github.com/ardatan/graphql-mesh/commit/900e84c9846f84e84746860cf3f1c4724e64f377)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - Bump potential CVE dependencies

- Updated dependencies
  [[`bf588d3`](https://github.com/ardatan/graphql-mesh/commit/bf588d372c0078378aaa24beea2da794af7949e6)]:
  - @graphql-mesh/utils@0.102.6
  - @graphql-mesh/config@0.104.7
  - @graphql-mesh/http@0.103.7
  - @graphql-mesh/runtime@0.103.7
  - @graphql-mesh/store@0.102.6
  - @graphql-mesh/types@0.102.6

## 0.96.4

### Patch Changes

- Updated dependencies
  [[`f1ce73e`](https://github.com/ardatan/graphql-mesh/commit/f1ce73e30040b461f78885352e0c9d292b8b0589)]:
  - @graphql-mesh/include@0.2.2

## 0.96.3

### Patch Changes

- [#7626](https://github.com/ardatan/graphql-mesh/pull/7626)
  [`fd245f2`](https://github.com/ardatan/graphql-mesh/commit/fd245f2619346667038d3fcce9aa097994368815)
  Thanks [@ardatan](https://github.com/ardatan)! - Migration tool for v0

- Updated dependencies
  [[`0443063`](https://github.com/ardatan/graphql-mesh/commit/04430632fb2fd5f90c264ad6ca9a0eb89a789c05)]:
  - @graphql-mesh/include@0.2.1

## 0.96.2

### Patch Changes

- Updated dependencies
  [[`7df3815`](https://github.com/ardatan/graphql-mesh/commit/7df381588b8f0934cf93d67cb9ac6268295f990e)]:
  - @graphql-mesh/runtime@0.103.6
  - @graphql-mesh/config@0.104.6
  - @graphql-mesh/http@0.103.6

## 0.96.1

### Patch Changes

- [#7339](https://github.com/ardatan/graphql-mesh/pull/7339)
  [`b50ad41`](https://github.com/ardatan/graphql-mesh/commit/b50ad4132197da143b2568f00b0136e013cee7d0)
  Thanks [@YassinEldeeb](https://github.com/YassinEldeeb)! - dependencies updates:
  - Added dependency
    [`node-libcurl@npm:@ardatan/node-libcurl@^4.0.2` ↗︎](https://www.npmjs.com/package/node-libcurl/v/4.0.2)
    (to `dependencies`)

- [#7601](https://github.com/ardatan/graphql-mesh/pull/7601)
  [`04251e5`](https://github.com/ardatan/graphql-mesh/commit/04251e57d05b91a2d4018ac63639d8b1eb56855a)
  Thanks [@ardatan](https://github.com/ardatan)! - Warn if \`node-libcurl\` is not available

## 0.96.0

### Patch Changes

- Updated dependencies
  [[`b7f6ebf`](https://github.com/ardatan/graphql-mesh/commit/b7f6ebfa077957c3a1ecad1fed449e972cb09ae0),
  [`3bf14b3`](https://github.com/ardatan/graphql-mesh/commit/3bf14b33ee621cce004a329928b8a04a68218016),
  [`b7f6ebf`](https://github.com/ardatan/graphql-mesh/commit/b7f6ebfa077957c3a1ecad1fed449e972cb09ae0),
  [`0a3e52c`](https://github.com/ardatan/graphql-mesh/commit/0a3e52c2ad2941e7c48f0e80706db41644797c2d),
  [`b7f6ebf`](https://github.com/ardatan/graphql-mesh/commit/b7f6ebfa077957c3a1ecad1fed449e972cb09ae0),
  [`b7f6ebf`](https://github.com/ardatan/graphql-mesh/commit/b7f6ebfa077957c3a1ecad1fed449e972cb09ae0)]:
  - @graphql-mesh/include@0.2.0
  - @graphql-mesh/utils@0.102.5
  - @graphql-mesh/config@0.104.5
  - @graphql-mesh/http@0.103.5
  - @graphql-mesh/runtime@0.103.5
  - @graphql-mesh/store@0.102.5
  - @graphql-mesh/types@0.102.5

## 0.95.4

### Patch Changes

- Updated dependencies
  [[`edbc074`](https://github.com/ardatan/graphql-mesh/commit/edbc074523ebc86114bb3342f86b7bcd9268d005),
  [`edbc074`](https://github.com/ardatan/graphql-mesh/commit/edbc074523ebc86114bb3342f86b7bcd9268d005),
  [`edbc074`](https://github.com/ardatan/graphql-mesh/commit/edbc074523ebc86114bb3342f86b7bcd9268d005)]:
  - @graphql-mesh/runtime@0.103.4
  - @graphql-mesh/types@0.102.4
  - @graphql-mesh/utils@0.102.4
  - @graphql-mesh/config@0.104.4
  - @graphql-mesh/http@0.103.4
  - @graphql-mesh/store@0.102.4

## 0.95.3

### Patch Changes

- Updated dependencies
  [[`14ec31f`](https://github.com/ardatan/graphql-mesh/commit/14ec31f95bc06e9a3d06fae387fc40cc534e01f4),
  [`14ec31f`](https://github.com/ardatan/graphql-mesh/commit/14ec31f95bc06e9a3d06fae387fc40cc534e01f4),
  [`14ec31f`](https://github.com/ardatan/graphql-mesh/commit/14ec31f95bc06e9a3d06fae387fc40cc534e01f4)]:
  - @graphql-mesh/runtime@0.103.3
  - @graphql-mesh/types@0.102.3
  - @graphql-mesh/utils@0.102.3
  - @graphql-mesh/config@0.104.3
  - @graphql-mesh/http@0.103.3
  - @graphql-mesh/store@0.102.3

## 0.95.2

### Patch Changes

- Updated dependencies
  [[`5d95aad`](https://github.com/ardatan/graphql-mesh/commit/5d95aad185448e8e3a004a08e364f98ee9bbee2a)]:
  - @graphql-mesh/utils@0.102.2
  - @graphql-mesh/config@0.104.2
  - @graphql-mesh/http@0.103.2
  - @graphql-mesh/runtime@0.103.2
  - @graphql-mesh/store@0.102.2
  - @graphql-mesh/types@0.102.2

## 0.95.1

### Patch Changes

- Updated dependencies
  [[`e49a7e6`](https://github.com/ardatan/graphql-mesh/commit/e49a7e69475b652a53a0f289a44247e8b7ea96de)]:
  - @graphql-mesh/utils@0.102.1
  - @graphql-mesh/config@0.104.1
  - @graphql-mesh/http@0.103.1
  - @graphql-mesh/runtime@0.103.1
  - @graphql-mesh/store@0.102.1
  - @graphql-mesh/types@0.102.1

## 0.95.0

### Patch Changes

- Updated dependencies
  [[`db41f96`](https://github.com/ardatan/graphql-mesh/commit/db41f96b392de95d5f3aff958df399bf58575373)]:
  - @graphql-mesh/types@0.102.0
  - @graphql-mesh/runtime@0.103.0
  - @graphql-mesh/utils@0.102.0
  - @graphql-mesh/config@0.104.0
  - @graphql-mesh/http@0.103.0
  - @graphql-mesh/store@0.102.0

## 0.94.3

### Patch Changes

- [#7523](https://github.com/ardatan/graphql-mesh/pull/7523)
  [`0d92bec`](https://github.com/ardatan/graphql-mesh/commit/0d92becd42cbd0f9b83e323e3f5e6c02c9925854)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - No default importFn for findAndParseConfig,
  making the processor use utils importFn

- Updated dependencies
  [[`eeab8fe`](https://github.com/ardatan/graphql-mesh/commit/eeab8fe6bd5d930a1faed22f8c78e302876de7af)]:
  - @graphql-mesh/http@0.102.1

## 0.94.2

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/config@0.103.1

## 0.94.1

### Patch Changes

- [#7509](https://github.com/ardatan/graphql-mesh/pull/7509)
  [`80dd30c`](https://github.com/ardatan/graphql-mesh/commit/80dd30c446ff8078dc7b183bfec2a32c117f7666)
  Thanks [@ardatan](https://github.com/ardatan)! - Align codegen configuration of source and main
  artifacts

## 0.94.0

### Patch Changes

- [#7497](https://github.com/ardatan/graphql-mesh/pull/7497)
  [`d784488`](https://github.com/ardatan/graphql-mesh/commit/d784488dcf04b3b0bf32f386baf8b48e1f20d27e)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.5.2` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.5.2)
    (from `^10.3.4`, in `dependencies`)

- [#7512](https://github.com/ardatan/graphql-mesh/pull/7512)
  [`190e9ec`](https://github.com/ardatan/graphql-mesh/commit/190e9ece9bc050a0564f3b5292ab5229e63d40a6)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.5.3` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.5.3)
    (from `^10.5.2`, in `dependencies`)

- [#7493](https://github.com/ardatan/graphql-mesh/pull/7493)
  [`78b7569`](https://github.com/ardatan/graphql-mesh/commit/78b7569dda8b797a28883ab34543b6b80f3d825a)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - Register tsconfig paths on startup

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
  [`d784488`](https://github.com/ardatan/graphql-mesh/commit/d784488dcf04b3b0bf32f386baf8b48e1f20d27e),
  [`190e9ec`](https://github.com/ardatan/graphql-mesh/commit/190e9ece9bc050a0564f3b5292ab5229e63d40a6),
  [`d784488`](https://github.com/ardatan/graphql-mesh/commit/d784488dcf04b3b0bf32f386baf8b48e1f20d27e),
  [`190e9ec`](https://github.com/ardatan/graphql-mesh/commit/190e9ece9bc050a0564f3b5292ab5229e63d40a6),
  [`78b7569`](https://github.com/ardatan/graphql-mesh/commit/78b7569dda8b797a28883ab34543b6b80f3d825a),
  [`d784488`](https://github.com/ardatan/graphql-mesh/commit/d784488dcf04b3b0bf32f386baf8b48e1f20d27e),
  [`78b7569`](https://github.com/ardatan/graphql-mesh/commit/78b7569dda8b797a28883ab34543b6b80f3d825a),
  [`0594ffd`](https://github.com/ardatan/graphql-mesh/commit/0594ffdd5dacb99d73cfa351439ce8356c3aff2a)]:
  - @graphql-mesh/config@0.103.0
  - @graphql-mesh/cross-helpers@0.4.6
  - @graphql-mesh/http@0.102.0
  - @graphql-mesh/runtime@0.102.0
  - @graphql-mesh/store@0.101.0
  - @graphql-mesh/types@0.101.0
  - @graphql-mesh/utils@0.101.0
  - @graphql-mesh/include@0.1.0

## 0.93.0

### Patch Changes

- [#7477](https://github.com/ardatan/graphql-mesh/pull/7477)
  [`c06a048`](https://github.com/ardatan/graphql-mesh/commit/c06a0482e7431683f0b75fde3aebbb97aca00c4c)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.3.4` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.3.4)
    (from `^10.2.3`, in `dependencies`)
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
  - @graphql-mesh/config@0.102.0
  - @graphql-mesh/cross-helpers@0.4.5
  - @graphql-mesh/http@0.101.0
  - @graphql-mesh/runtime@0.101.0
  - @graphql-mesh/store@0.100.0
  - @graphql-mesh/types@0.100.0
  - @graphql-mesh/utils@0.100.0

## 0.92.10

### Patch Changes

- [`a1bfc49`](https://github.com/ardatan/graphql-mesh/commit/a1bfc492ac3378f22b79a51824407e776b496a84)
  Thanks [@ardatan](https://github.com/ardatan)! - Removed non-functional \`trustProxy\` option in
  the config schema This might cause a non-functional config schemna validation warning This change
  does not have any impact on the functionality of the Mesh
- Updated dependencies
  [[`a1bfc49`](https://github.com/ardatan/graphql-mesh/commit/a1bfc492ac3378f22b79a51824407e776b496a84)]:
  - @graphql-mesh/types@0.99.7
  - @graphql-mesh/config@0.101.8
  - @graphql-mesh/http@0.100.9
  - @graphql-mesh/runtime@0.100.8
  - @graphql-mesh/store@0.99.7
  - @graphql-mesh/utils@0.99.7

## 0.92.9

### Patch Changes

- Updated dependencies
  [[`6c67e77`](https://github.com/ardatan/graphql-mesh/commit/6c67e77d3c308615a733577293ecb6dd55793aeb),
  [`6c67e77`](https://github.com/ardatan/graphql-mesh/commit/6c67e77d3c308615a733577293ecb6dd55793aeb),
  [`6c67e77`](https://github.com/ardatan/graphql-mesh/commit/6c67e77d3c308615a733577293ecb6dd55793aeb),
  [`6c67e77`](https://github.com/ardatan/graphql-mesh/commit/6c67e77d3c308615a733577293ecb6dd55793aeb)]:
  - @graphql-mesh/runtime@0.100.7
  - @graphql-mesh/types@0.99.6
  - @graphql-mesh/utils@0.99.6
  - @graphql-mesh/config@0.101.7
  - @graphql-mesh/http@0.100.8
  - @graphql-mesh/store@0.99.6

## 0.92.8

### Patch Changes

- [#7427](https://github.com/ardatan/graphql-mesh/pull/7427)
  [`8be81d2`](https://github.com/ardatan/graphql-mesh/commit/8be81d25aac222f37ba7bc44592c39b0f53ace95)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - dependencies updates:
  - Added dependency
    [`@graphql-mesh/include@^0.0.0` ↗︎](https://www.npmjs.com/package/@graphql-mesh/include/v/0.0.0)
    (to `dependencies`)
  - Removed dependency [`jiti@^1.21.6` ↗︎](https://www.npmjs.com/package/jiti/v/1.21.6) (from
    `dependencies`)

- [#7427](https://github.com/ardatan/graphql-mesh/pull/7427)
  [`8be81d2`](https://github.com/ardatan/graphql-mesh/commit/8be81d25aac222f37ba7bc44592c39b0f53ace95)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - Resolve tsconfig paths when importing config
  files

- Updated dependencies
  [[`6fc03b6`](https://github.com/ardatan/graphql-mesh/commit/6fc03b6f138ebc81a477fbf0c222ab6e1d882497),
  [`8be81d2`](https://github.com/ardatan/graphql-mesh/commit/8be81d25aac222f37ba7bc44592c39b0f53ace95)]:
  - @graphql-mesh/http@0.100.7
  - @graphql-mesh/include@0.0.1

## 0.92.7

### Patch Changes

- Updated dependencies
  [[`f5214eb`](https://github.com/ardatan/graphql-mesh/commit/f5214eb67e6a4fb702695207968d66cef03ca4dd)]:
  - @graphql-mesh/runtime@0.100.6
  - @graphql-mesh/config@0.101.6
  - @graphql-mesh/http@0.100.6

## 0.92.6

### Patch Changes

- [`6827510`](https://github.com/ardatan/graphql-mesh/commit/68275106a5e8f0e173126aad75e5cdc4833d646d)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - Use jiti importer by default when parsing
  config

## 0.92.5

### Patch Changes

- Updated dependencies
  [[`33c23e8`](https://github.com/ardatan/graphql-mesh/commit/33c23e83a60328df806a8adc8d262a0c6de7e5a4)]:
  - @graphql-mesh/utils@0.99.5
  - @graphql-mesh/config@0.101.5
  - @graphql-mesh/http@0.100.5
  - @graphql-mesh/runtime@0.100.5
  - @graphql-mesh/store@0.99.5
  - @graphql-mesh/types@0.99.5

## 0.92.4

### Patch Changes

- Updated dependencies
  [[`597e790`](https://github.com/ardatan/graphql-mesh/commit/597e7905e542be06e7f576d8ffde3f94d7b0630b),
  [`597e790`](https://github.com/ardatan/graphql-mesh/commit/597e7905e542be06e7f576d8ffde3f94d7b0630b)]:
  - @graphql-mesh/utils@0.99.4
  - @graphql-mesh/config@0.101.4
  - @graphql-mesh/http@0.100.4
  - @graphql-mesh/runtime@0.100.4
  - @graphql-mesh/store@0.99.4
  - @graphql-mesh/types@0.99.4

## 0.92.3

### Patch Changes

- [#7360](https://github.com/ardatan/graphql-mesh/pull/7360)
  [`5e5dec5`](https://github.com/ardatan/graphql-mesh/commit/5e5dec51b571df8d23a4379f61fd7fbd7a3df58e)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - dependencies updates:
  - Added dependency [`jiti@^1.21.6` ↗︎](https://www.npmjs.com/package/jiti/v/1.21.6) (to
    `dependencies`)

- [#7360](https://github.com/ardatan/graphql-mesh/pull/7360)
  [`5e5dec5`](https://github.com/ardatan/graphql-mesh/commit/5e5dec51b571df8d23a4379f61fd7fbd7a3df58e)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - Use jiti as default JS importer

- Updated dependencies
  [[`5e5dec5`](https://github.com/ardatan/graphql-mesh/commit/5e5dec51b571df8d23a4379f61fd7fbd7a3df58e),
  [`5e5dec5`](https://github.com/ardatan/graphql-mesh/commit/5e5dec51b571df8d23a4379f61fd7fbd7a3df58e)]:
  - @graphql-mesh/utils@0.99.3
  - @graphql-mesh/config@0.101.3
  - @graphql-mesh/http@0.100.3
  - @graphql-mesh/runtime@0.100.3
  - @graphql-mesh/store@0.99.3
  - @graphql-mesh/types@0.99.3

## 0.92.2

### Patch Changes

- Updated dependencies
  [[`4bc495c`](https://github.com/ardatan/graphql-mesh/commit/4bc495c03493f18c85e11f3f5fb54b3c35d16d8e),
  [`4bc495c`](https://github.com/ardatan/graphql-mesh/commit/4bc495c03493f18c85e11f3f5fb54b3c35d16d8e),
  [`4bc495c`](https://github.com/ardatan/graphql-mesh/commit/4bc495c03493f18c85e11f3f5fb54b3c35d16d8e)]:
  - @graphql-mesh/runtime@0.100.2
  - @graphql-mesh/types@0.99.2
  - @graphql-mesh/utils@0.99.2
  - @graphql-mesh/config@0.101.2
  - @graphql-mesh/http@0.100.2
  - @graphql-mesh/store@0.99.2

## 0.92.1

### Patch Changes

- Updated dependencies
  [[`7800514`](https://github.com/ardatan/graphql-mesh/commit/780051468203f3e82e7fee4ac40ce8b8a2cb10a3),
  [`7800514`](https://github.com/ardatan/graphql-mesh/commit/780051468203f3e82e7fee4ac40ce8b8a2cb10a3),
  [`7800514`](https://github.com/ardatan/graphql-mesh/commit/780051468203f3e82e7fee4ac40ce8b8a2cb10a3)]:
  - @graphql-mesh/runtime@0.100.1
  - @graphql-mesh/types@0.99.1
  - @graphql-mesh/utils@0.99.1
  - @graphql-mesh/config@0.101.1
  - @graphql-mesh/http@0.100.1
  - @graphql-mesh/store@0.99.1

## 0.92.0

### Minor Changes

- [#7261](https://github.com/ardatan/graphql-mesh/pull/7261)
  [`a8e3f00`](https://github.com/ardatan/graphql-mesh/commit/a8e3f003264f2a4703a35a08667818fa8800dc00)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - Use jiti import from @graphql-mesh/utils
  instead of tsx

### Patch Changes

- [#7218](https://github.com/ardatan/graphql-mesh/pull/7218)
  [`ededa2c`](https://github.com/ardatan/graphql-mesh/commit/ededa2c9e0fd44b338f2d3c66adfa1b59b130fa2)
  Thanks [@EmrysMyrddin](https://github.com/EmrysMyrddin)! - dependencies updates:
  - Updated dependency [`rimraf@^6.0.0` ↗︎](https://www.npmjs.com/package/rimraf/v/6.0.0) (from
    `^5.0.0`, in `dependencies`)

- [#7244](https://github.com/ardatan/graphql-mesh/pull/7244)
  [`522788e`](https://github.com/ardatan/graphql-mesh/commit/522788ef35f7ae415d16e08e53c25eb51d9078d8)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`rimraf@^6.0.0` ↗︎](https://www.npmjs.com/package/rimraf/v/6.0.0) (from
    `^5.0.0`, in `dependencies`)

- [#7261](https://github.com/ardatan/graphql-mesh/pull/7261)
  [`a8e3f00`](https://github.com/ardatan/graphql-mesh/commit/a8e3f003264f2a4703a35a08667818fa8800dc00)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - dependencies updates:
  - Removed dependency [`tsx@^4.7.1` ↗︎](https://www.npmjs.com/package/tsx/v/4.7.1) (from
    `dependencies`)
- Updated dependencies
  [[`a8e3f00`](https://github.com/ardatan/graphql-mesh/commit/a8e3f003264f2a4703a35a08667818fa8800dc00),
  [`a8e3f00`](https://github.com/ardatan/graphql-mesh/commit/a8e3f003264f2a4703a35a08667818fa8800dc00)]:
  - @graphql-mesh/utils@0.99.0
  - @graphql-mesh/config@0.101.0
  - @graphql-mesh/http@0.100.0
  - @graphql-mesh/runtime@0.100.0
  - @graphql-mesh/store@0.99.0
  - @graphql-mesh/types@0.99.0

## 0.91.2

### Patch Changes

- [#7185](https://github.com/ardatan/graphql-mesh/pull/7185)
  [`0d916a4`](https://github.com/ardatan/graphql-mesh/commit/0d916a4b4603ca57a383337f42c51ef8d5f4ae3d)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.2.3` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.2.3)
    (from `^10.2.1`, in `dependencies`)
- Updated dependencies
  [[`0d916a4`](https://github.com/ardatan/graphql-mesh/commit/0d916a4b4603ca57a383337f42c51ef8d5f4ae3d),
  [`0d916a4`](https://github.com/ardatan/graphql-mesh/commit/0d916a4b4603ca57a383337f42c51ef8d5f4ae3d),
  [`8a04cf7`](https://github.com/ardatan/graphql-mesh/commit/8a04cf7abff41122d5268c57acfb26e97712730b),
  [`0d916a4`](https://github.com/ardatan/graphql-mesh/commit/0d916a4b4603ca57a383337f42c51ef8d5f4ae3d),
  [`0d916a4`](https://github.com/ardatan/graphql-mesh/commit/0d916a4b4603ca57a383337f42c51ef8d5f4ae3d),
  [`0d916a4`](https://github.com/ardatan/graphql-mesh/commit/0d916a4b4603ca57a383337f42c51ef8d5f4ae3d),
  [`0d916a4`](https://github.com/ardatan/graphql-mesh/commit/0d916a4b4603ca57a383337f42c51ef8d5f4ae3d),
  [`0d916a4`](https://github.com/ardatan/graphql-mesh/commit/0d916a4b4603ca57a383337f42c51ef8d5f4ae3d),
  [`8a04cf7`](https://github.com/ardatan/graphql-mesh/commit/8a04cf7abff41122d5268c57acfb26e97712730b)]:
  - @graphql-mesh/config@0.100.12
  - @graphql-mesh/cross-helpers@0.4.4
  - @graphql-mesh/http@0.99.12
  - @graphql-mesh/runtime@0.99.12
  - @graphql-mesh/store@0.98.10
  - @graphql-mesh/types@0.98.10
  - @graphql-mesh/utils@0.98.10

## 0.91.1

### Patch Changes

- Updated dependencies
  [[`f985978`](https://github.com/ardatan/graphql-mesh/commit/f9859784ad854207e4d32bda11c904b5301610ee),
  [`7544594`](https://github.com/ardatan/graphql-mesh/commit/75445949f91f225ffed15491b8040b61ec4cf3ae)]:
  - @graphql-mesh/utils@0.98.9
  - @graphql-mesh/runtime@0.99.11
  - @graphql-mesh/config@0.100.11
  - @graphql-mesh/http@0.99.11
  - @graphql-mesh/store@0.98.9
  - @graphql-mesh/types@0.98.9

## 0.91.0

### Minor Changes

- [#7131](https://github.com/ardatan/graphql-mesh/pull/7131)
  [`bc0c083`](https://github.com/ardatan/graphql-mesh/commit/bc0c083f36eb69517e3dc484a43ee8c01086719a)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - use tsx instead of ts-node

### Patch Changes

- [#7131](https://github.com/ardatan/graphql-mesh/pull/7131)
  [`bc0c083`](https://github.com/ardatan/graphql-mesh/commit/bc0c083f36eb69517e3dc484a43ee8c01086719a)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - dependencies updates:
  - Added dependency [`tsx@^4.7.1` ↗︎](https://www.npmjs.com/package/tsx/v/4.7.1) (to `dependencies`)
  - Removed dependency [`json5@^2.2.3` ↗︎](https://www.npmjs.com/package/json5/v/2.2.3) (from
    `dependencies`)
  - Removed dependency [`ts-node@^10.9.2` ↗︎](https://www.npmjs.com/package/ts-node/v/10.9.2) (from
    `dependencies`)
  - Removed dependency
    [`tsconfig-paths@^4.2.0` ↗︎](https://www.npmjs.com/package/tsconfig-paths/v/4.2.0) (from
    `dependencies`)

- [`92dc600`](https://github.com/ardatan/graphql-mesh/commit/92dc6000f82e0bf9b5800fe641ae7eb51c338281)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - Use user-defined paths for switch cases
  matching

## 0.90.12

### Patch Changes

- Updated dependencies
  [[`6a99c52`](https://github.com/ardatan/graphql-mesh/commit/6a99c52644a399f9992487faa549907e36c73b9a)]:
  - @graphql-mesh/runtime@0.99.10
  - @graphql-mesh/config@0.100.10
  - @graphql-mesh/http@0.99.10

## 0.90.11

### Patch Changes

- Updated dependencies
  [[`88d6232`](https://github.com/ardatan/graphql-mesh/commit/88d623289e187435ddc88bbe3f4623a727101207),
  [`b5bf97c`](https://github.com/ardatan/graphql-mesh/commit/b5bf97c6fd92dbfa9ed88e03003910a1247149a0),
  [`4c75671`](https://github.com/ardatan/graphql-mesh/commit/4c756717247eb0a8f3431e31e6c86fc97297bd32),
  [`88d6232`](https://github.com/ardatan/graphql-mesh/commit/88d623289e187435ddc88bbe3f4623a727101207),
  [`88d6232`](https://github.com/ardatan/graphql-mesh/commit/88d623289e187435ddc88bbe3f4623a727101207)]:
  - @graphql-mesh/utils@0.98.8
  - @graphql-mesh/config@0.100.9
  - @graphql-mesh/types@0.98.8
  - @graphql-mesh/runtime@0.99.9
  - @graphql-mesh/http@0.99.9
  - @graphql-mesh/store@0.98.8

## 0.90.10

### Patch Changes

- Updated dependencies
  [[`19e90eb`](https://github.com/ardatan/graphql-mesh/commit/19e90ebc82b6636b9e89118efe672b67459514c1)]:
  - @graphql-mesh/store@0.98.7
  - @graphql-mesh/config@0.100.8
  - @graphql-mesh/types@0.98.7
  - @graphql-mesh/http@0.99.8
  - @graphql-mesh/runtime@0.99.8
  - @graphql-mesh/utils@0.98.7

## 0.90.9

### Patch Changes

- [#7030](https://github.com/ardatan/graphql-mesh/pull/7030)
  [`270679b`](https://github.com/ardatan/graphql-mesh/commit/270679bb81046727ffe417800cbaa9924fb1bf5c)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.2.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.2.1)
    (from `^10.2.0`, in `dependencies`)
- Updated dependencies
  [[`270679b`](https://github.com/ardatan/graphql-mesh/commit/270679bb81046727ffe417800cbaa9924fb1bf5c),
  [`270679b`](https://github.com/ardatan/graphql-mesh/commit/270679bb81046727ffe417800cbaa9924fb1bf5c),
  [`270679b`](https://github.com/ardatan/graphql-mesh/commit/270679bb81046727ffe417800cbaa9924fb1bf5c),
  [`270679b`](https://github.com/ardatan/graphql-mesh/commit/270679bb81046727ffe417800cbaa9924fb1bf5c),
  [`e569774`](https://github.com/ardatan/graphql-mesh/commit/e569774dd6491dd64093323b751f4926cf428932),
  [`270679b`](https://github.com/ardatan/graphql-mesh/commit/270679bb81046727ffe417800cbaa9924fb1bf5c),
  [`270679b`](https://github.com/ardatan/graphql-mesh/commit/270679bb81046727ffe417800cbaa9924fb1bf5c),
  [`270679b`](https://github.com/ardatan/graphql-mesh/commit/270679bb81046727ffe417800cbaa9924fb1bf5c)]:
  - @graphql-mesh/config@0.100.7
  - @graphql-mesh/cross-helpers@0.4.3
  - @graphql-mesh/http@0.99.7
  - @graphql-mesh/runtime@0.99.7
  - @graphql-mesh/store@0.98.6
  - @graphql-mesh/types@0.98.6
  - @graphql-mesh/utils@0.98.6

## 0.90.8

### Patch Changes

- [`8e336b7`](https://github.com/ardatan/graphql-mesh/commit/8e336b781df516c8b106f2882a7c6f1d71909ce6)
  Thanks [@ardatan](https://github.com/ardatan)! - Use `register` from `node:module` only if it
  exists

## 0.90.7

### Patch Changes

- [#6936](https://github.com/ardatan/graphql-mesh/pull/6936)
  [`c4d2249`](https://github.com/ardatan/graphql-mesh/commit/c4d22497b4249f9a0969e1d01efbe0721774ce73)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Added dependency [`ws@^8.17.0` ↗︎](https://www.npmjs.com/package/ws/v/8.17.0) (to `dependencies`)
  - Removed dependency
    [`uWebSockets.js@uNetworking/uWebSockets.js#semver:^20` ↗︎](https://www.npmjs.com/package/uWebSockets.js/v/20.0.0)
    (from `dependencies`)

- [#7001](https://github.com/ardatan/graphql-mesh/pull/7001)
  [`885d540`](https://github.com/ardatan/graphql-mesh/commit/885d5409343d37bc85edc34c5e2a444a8e0794e1)
  Thanks [@gilgardosh](https://github.com/gilgardosh)! - Fix 'mesh build' command ESM compatibility

- Updated dependencies
  [[`c4d2249`](https://github.com/ardatan/graphql-mesh/commit/c4d22497b4249f9a0969e1d01efbe0721774ce73)]:
  - @graphql-mesh/utils@0.98.5
  - @graphql-mesh/config@0.100.6
  - @graphql-mesh/http@0.99.6
  - @graphql-mesh/runtime@0.99.6
  - @graphql-mesh/store@0.98.5
  - @graphql-mesh/types@0.98.5

## 0.90.6

### Patch Changes

- [#5966](https://github.com/ardatan/graphql-mesh/pull/5966)
  [`8f2349c`](https://github.com/ardatan/graphql-mesh/commit/8f2349c6ed05e8d06566d3c028d805e4de6f52e7)
  Thanks [@cweckesser](https://github.com/cweckesser)! - Fix TS artifact generation when running
  Mesh build command so no reference to Mesh config script files (TS/JS) are included in the built
  sources.

## 0.90.5

### Patch Changes

- Updated dependencies
  [[`fb59244`](https://github.com/ardatan/graphql-mesh/commit/fb592447c12950582881b24c0ca035a34d2ca48c)]:
  - @graphql-mesh/runtime@0.99.5
  - @graphql-mesh/types@0.98.4
  - @graphql-mesh/utils@0.98.4
  - @graphql-mesh/config@0.100.5
  - @graphql-mesh/http@0.99.5
  - @graphql-mesh/store@0.98.4

## 0.90.4

### Patch Changes

- Updated dependencies
  [[`d9b5137`](https://github.com/ardatan/graphql-mesh/commit/d9b513704f7083d523f03d1dbb379a5fb27580c4)]:
  - @graphql-mesh/runtime@0.99.4
  - @graphql-mesh/config@0.100.4
  - @graphql-mesh/http@0.99.4

## 0.90.3

### Patch Changes

- Updated dependencies
  [[`c47b2aa`](https://github.com/ardatan/graphql-mesh/commit/c47b2aa8c225f04157c1391c638f866bb01edffa)]:
  - @graphql-mesh/runtime@0.99.3
  - @graphql-mesh/types@0.98.3
  - @graphql-mesh/utils@0.98.3
  - @graphql-mesh/config@0.100.3
  - @graphql-mesh/http@0.99.3
  - @graphql-mesh/store@0.98.3

## 0.90.2

### Patch Changes

- [`96dd11d`](https://github.com/ardatan/graphql-mesh/commit/96dd11d3c5b70a4971e56d47c8b200d4dc980f38)
  Thanks [@ardatan](https://github.com/ardatan)! - Bump GraphQL Tools versions

- Updated dependencies
  [[`96dd11d`](https://github.com/ardatan/graphql-mesh/commit/96dd11d3c5b70a4971e56d47c8b200d4dc980f38)]:
  - @graphql-mesh/runtime@0.99.2
  - @graphql-mesh/cross-helpers@0.4.2
  - @graphql-mesh/config@0.100.2
  - @graphql-mesh/store@0.98.2
  - @graphql-mesh/types@0.98.2
  - @graphql-mesh/utils@0.98.2
  - @graphql-mesh/http@0.99.2

## 0.90.1

### Patch Changes

- [#6903](https://github.com/ardatan/graphql-mesh/pull/6903)
  [`6044b7f`](https://github.com/ardatan/graphql-mesh/commit/6044b7f8bd72ee3d4460d9f09f303ea6fc4e007b)
  Thanks [@ardatan](https://github.com/ardatan)! - Previously GraphQL Yoga also had a health check
  endpoint in `/health` path while Mesh's health check endpoint is `/healthcheck`. Now they are both
  aligned. Also now you can customize the health check endpoint within Mesh Configuration using
  `serve.healthCheckEndpoint` key. Default value is `/healthcheck.

  ```yaml
  serve:
    healthCheckEndpoint: /health
  ```

  **Action Required:** If you are using GraphQL Yoga's endpoint `/health`, instead of
  `/healthcheck`, you should update your health check endpoint to `/health` in the configuration
  like above to keep the behavior.

- Updated dependencies
  [[`6044b7f`](https://github.com/ardatan/graphql-mesh/commit/6044b7f8bd72ee3d4460d9f09f303ea6fc4e007b)]:
  - @graphql-mesh/types@0.98.1
  - @graphql-mesh/http@0.99.1
  - @graphql-mesh/runtime@0.99.1
  - @graphql-mesh/utils@0.98.1
  - @graphql-mesh/config@0.100.1
  - @graphql-mesh/store@0.98.1

## 0.90.0

### Patch Changes

- Updated dependencies
  [[`2fcadce`](https://github.com/ardatan/graphql-mesh/commit/2fcadce67b9acbcab2a14aa9ea57dbb84101f0b5),
  [`2fcadce`](https://github.com/ardatan/graphql-mesh/commit/2fcadce67b9acbcab2a14aa9ea57dbb84101f0b5),
  [`2fcadce`](https://github.com/ardatan/graphql-mesh/commit/2fcadce67b9acbcab2a14aa9ea57dbb84101f0b5),
  [`2fcadce`](https://github.com/ardatan/graphql-mesh/commit/2fcadce67b9acbcab2a14aa9ea57dbb84101f0b5),
  [`6399add`](https://github.com/ardatan/graphql-mesh/commit/6399addeeca2d5cf0bf545c537d01c784de65e84),
  [`666b79c`](https://github.com/ardatan/graphql-mesh/commit/666b79c5bd03f86da29b479b5902741b5ad506e8),
  [`6399add`](https://github.com/ardatan/graphql-mesh/commit/6399addeeca2d5cf0bf545c537d01c784de65e84)]:
  - @graphql-mesh/http@0.99.0
  - @graphql-mesh/runtime@0.99.0
  - @graphql-mesh/types@0.98.0
  - @graphql-mesh/utils@0.98.0
  - @graphql-mesh/config@0.100.0
  - @graphql-mesh/store@0.98.0

## 0.89.9

### Patch Changes

- [#6797](https://github.com/ardatan/graphql-mesh/pull/6797)
  [`edc0752`](https://github.com/ardatan/graphql-mesh/commit/edc0752e5393150833aa1f4501cd478aca7e4c34)
  Thanks [@ardatan](https://github.com/ardatan)! - Update introspection on schema updates via
  polling

- Updated dependencies
  [[`edc0752`](https://github.com/ardatan/graphql-mesh/commit/edc0752e5393150833aa1f4501cd478aca7e4c34),
  [`edc0752`](https://github.com/ardatan/graphql-mesh/commit/edc0752e5393150833aa1f4501cd478aca7e4c34),
  [`afe0cc5`](https://github.com/ardatan/graphql-mesh/commit/afe0cc5ddfc7a1291dc878c61793b58850ae848b)]:
  - @graphql-mesh/http@0.98.8
  - @graphql-mesh/runtime@0.98.8
  - @graphql-mesh/config@0.99.9

## 0.89.8

### Patch Changes

- Updated dependencies
  [[`c008dda`](https://github.com/ardatan/graphql-mesh/commit/c008ddae4bd617497a2a9bd70e8c90667c2b1ddc)]:
  - @graphql-mesh/runtime@0.98.7
  - @graphql-mesh/config@0.99.8
  - @graphql-mesh/http@0.98.7

## 0.89.7

### Patch Changes

- Updated dependencies
  [[`52f74e7`](https://github.com/ardatan/graphql-mesh/commit/52f74e75219a32d30dea693a571c64c9c7519eb6)]:
  - @graphql-mesh/types@0.97.5
  - @graphql-mesh/config@0.99.7
  - @graphql-mesh/http@0.98.6
  - @graphql-mesh/runtime@0.98.6
  - @graphql-mesh/store@0.97.5
  - @graphql-mesh/utils@0.97.5

## 0.89.6

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/config@0.99.6

## 0.89.5

### Patch Changes

- Updated dependencies
  [[`18e0d49`](https://github.com/ardatan/graphql-mesh/commit/18e0d495053f0b67fd1ba488270318e5d11309f8)]:
  - @graphql-mesh/runtime@0.98.5
  - @graphql-mesh/config@0.99.5
  - @graphql-mesh/http@0.98.5

## 0.89.4

### Patch Changes

- [`e2fb7ed`](https://github.com/ardatan/graphql-mesh/commit/e2fb7edb8b02a53fa6f1b1f1fba629ea7c84488f)
  Thanks [@ardatan](https://github.com/ardatan)! - Terminate handler registry

- Updated dependencies
  [[`e2fb7ed`](https://github.com/ardatan/graphql-mesh/commit/e2fb7edb8b02a53fa6f1b1f1fba629ea7c84488f),
  [`e2fb7ed`](https://github.com/ardatan/graphql-mesh/commit/e2fb7edb8b02a53fa6f1b1f1fba629ea7c84488f),
  [`ff33394`](https://github.com/ardatan/graphql-mesh/commit/ff3339451d8911f9b9265e158ad86844648ee12f)]:
  - @graphql-mesh/utils@0.97.4
  - @graphql-mesh/types@0.97.4
  - @graphql-mesh/config@0.99.4
  - @graphql-mesh/http@0.98.4
  - @graphql-mesh/runtime@0.98.4
  - @graphql-mesh/store@0.97.4

## 0.89.3

### Patch Changes

- Updated dependencies
  [[`57f4a60`](https://github.com/ardatan/graphql-mesh/commit/57f4a601c1f9819937c784ab9aae68f3368cbefd)]:
  - @graphql-mesh/types@0.97.3
  - @graphql-mesh/config@0.99.3
  - @graphql-mesh/http@0.98.3
  - @graphql-mesh/runtime@0.98.3
  - @graphql-mesh/store@0.97.3
  - @graphql-mesh/utils@0.97.3

## 0.89.2

### Patch Changes

- Updated dependencies
  [[`7a712ab`](https://github.com/ardatan/graphql-mesh/commit/7a712ab915ac3216765951080e689d510b5682a6)]:
  - @graphql-mesh/types@0.97.2
  - @graphql-mesh/config@0.99.2
  - @graphql-mesh/http@0.98.2
  - @graphql-mesh/runtime@0.98.2
  - @graphql-mesh/store@0.97.2
  - @graphql-mesh/utils@0.97.2

## 0.89.1

### Patch Changes

- Updated dependencies
  [[`dbaf72c`](https://github.com/ardatan/graphql-mesh/commit/dbaf72c4520f64524dce14b798019639c4d57020)]:
  - @graphql-mesh/types@0.97.1
  - @graphql-mesh/config@0.99.1
  - @graphql-mesh/http@0.98.1
  - @graphql-mesh/runtime@0.98.1
  - @graphql-mesh/store@0.97.1
  - @graphql-mesh/utils@0.97.1

## 0.89.0

### Patch Changes

- Updated dependencies
  [[`92dce67`](https://github.com/ardatan/graphql-mesh/commit/92dce67df35d70001ca9c818870a85256175279a),
  [`70b05a2`](https://github.com/ardatan/graphql-mesh/commit/70b05a20a948b5ebed5306c14710c8839225cdad)]:
  - @graphql-mesh/types@0.97.0
  - @graphql-mesh/utils@0.97.0
  - @graphql-mesh/config@0.99.0
  - @graphql-mesh/http@0.98.0
  - @graphql-mesh/runtime@0.98.0
  - @graphql-mesh/store@0.97.0

## 0.88.9

### Patch Changes

- Updated dependencies
  [[`0f274ef`](https://github.com/ardatan/graphql-mesh/commit/0f274ef8177068da65e50e08607998d0ed63e8b9)]:
  - @graphql-mesh/utils@0.96.6
  - @graphql-mesh/config@0.98.7
  - @graphql-mesh/http@0.97.7
  - @graphql-mesh/runtime@0.97.7
  - @graphql-mesh/store@0.96.6
  - @graphql-mesh/types@0.96.6

## 0.88.8

### Patch Changes

- [#6572](https://github.com/ardatan/graphql-mesh/pull/6572)
  [`74f2042`](https://github.com/ardatan/graphql-mesh/commit/74f20429bb725696315c937d6055cf99b6d2c30e)
  Thanks [@bwobst](https://github.com/bwobst)! - Fix for honoring the --throwOnInvalidConfig flag

## 0.88.7

### Patch Changes

- [`2e67aa0`](https://github.com/ardatan/graphql-mesh/commit/2e67aa0f37f2d438d5d7b766d45afb8d126556ee)
  Thanks [@ardatan](https://github.com/ardatan)! - Bump node-libcurl

- Updated dependencies
  [[`89d8dd6`](https://github.com/ardatan/graphql-mesh/commit/89d8dd6dde4b74a9c3edb3438ef23f2498d94276),
  [`4b3ea1d`](https://github.com/ardatan/graphql-mesh/commit/4b3ea1d4ac804341d8dcae289ec1eac37026b908)]:
  - @graphql-mesh/runtime@0.97.6
  - @graphql-mesh/types@0.96.5
  - @graphql-mesh/config@0.98.6
  - @graphql-mesh/http@0.97.6
  - @graphql-mesh/store@0.96.5
  - @graphql-mesh/utils@0.96.5

## 0.88.6

### Patch Changes

- Updated dependencies
  [[`a7984e5`](https://github.com/ardatan/graphql-mesh/commit/a7984e5ab214ddd7f75dca0f03b2e7e8ad768211),
  [`ae7b085`](https://github.com/ardatan/graphql-mesh/commit/ae7b085e93ba911f03bbfd2a15ff9ca8be9f4de8)]:
  - @graphql-mesh/http@0.97.5
  - @graphql-mesh/config@0.98.5
  - @graphql-mesh/types@0.96.4
  - @graphql-mesh/runtime@0.97.5
  - @graphql-mesh/store@0.96.4
  - @graphql-mesh/utils@0.96.4

## 0.88.5

### Patch Changes

- Updated dependencies
  [[`ac26793`](https://github.com/ardatan/graphql-mesh/commit/ac26793e59f76f0839b61a8030e0eefc7383e640)]:
  - @graphql-mesh/types@0.96.3
  - @graphql-mesh/config@0.98.4
  - @graphql-mesh/http@0.97.4
  - @graphql-mesh/runtime@0.97.4
  - @graphql-mesh/store@0.96.3
  - @graphql-mesh/utils@0.96.3

## 0.88.4

### Patch Changes

- [#6352](https://github.com/ardatan/graphql-mesh/pull/6352)
  [`10b01a1`](https://github.com/ardatan/graphql-mesh/commit/10b01a1794eaf4313ba8084b409260b99b78ee87)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Removed dependency [`node-libcurl@^3.0.0` ↗︎](https://www.npmjs.com/package/node-libcurl/v/3.0.0)
    (from `dependencies`)

## 0.88.3

### Patch Changes

- [#6264](https://github.com/ardatan/graphql-mesh/pull/6264)
  [`4fac014`](https://github.com/ardatan/graphql-mesh/commit/4fac01400544bc6e8b2a4ae55f1a4dd4771bbc5c)
  Thanks [@ardatan](https://github.com/ardatan)! - Implement polling

- Updated dependencies
  [[`d758afa`](https://github.com/ardatan/graphql-mesh/commit/d758afa7da55cf3ed6b4ed9e8cccfd0ed67fe658),
  [`4fac014`](https://github.com/ardatan/graphql-mesh/commit/4fac01400544bc6e8b2a4ae55f1a4dd4771bbc5c)]:
  - @graphql-mesh/types@0.96.2
  - @graphql-mesh/config@0.98.3
  - @graphql-mesh/store@0.96.2
  - @graphql-mesh/http@0.97.3
  - @graphql-mesh/runtime@0.97.3
  - @graphql-mesh/utils@0.96.2

## 0.88.2

### Patch Changes

- [#6288](https://github.com/ardatan/graphql-mesh/pull/6288)
  [`a780dd8`](https://github.com/ardatan/graphql-mesh/commit/a780dd849b79000396246edfe0cb251eb91d7d74)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`cosmiconfig@^9.0.0` ↗︎](https://www.npmjs.com/package/cosmiconfig/v/9.0.0)
    (from `^8.1.3`, in `dependencies`)

- [`2482dc4`](https://github.com/ardatan/graphql-mesh/commit/2482dc4adc02ace4dc4322d6527a928f7c1efa88)
  Thanks [@ardatan](https://github.com/ardatan)! - Stop uWebSockets.js gracefully

- Updated dependencies
  [[`0825974`](https://github.com/ardatan/graphql-mesh/commit/08259742cf6ef1243e1d4124e90d91af0c05d383)]:
  - @graphql-mesh/store@0.96.1
  - @graphql-mesh/config@0.98.2
  - @graphql-mesh/types@0.96.1
  - @graphql-mesh/http@0.97.2
  - @graphql-mesh/runtime@0.97.2
  - @graphql-mesh/utils@0.96.1

## 0.88.1

### Patch Changes

- Updated dependencies
  [[`730398204`](https://github.com/ardatan/graphql-mesh/commit/730398204176837acb13f2c0cf1e22a64c56bde9),
  [`0c4940802`](https://github.com/ardatan/graphql-mesh/commit/0c49408027896e99537683ee063231c5c0ac0a1b)]:
  - @graphql-mesh/runtime@0.97.1
  - @graphql-mesh/config@0.98.1
  - @graphql-mesh/http@0.97.1

## 0.88.0

### Patch Changes

- Updated dependencies
  [[`5c6a8f784`](https://github.com/ardatan/graphql-mesh/commit/5c6a8f784a787641b90349e584b49de629cc41ff)]:
  - @graphql-mesh/types@0.96.0
  - @graphql-mesh/config@0.98.0
  - @graphql-mesh/http@0.97.0
  - @graphql-mesh/runtime@0.97.0
  - @graphql-mesh/store@0.96.0
  - @graphql-mesh/utils@0.96.0

## 0.87.16

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.96.13
  - @graphql-mesh/utils@0.95.8
  - @graphql-mesh/config@0.97.15
  - @graphql-mesh/http@0.96.14
  - @graphql-mesh/store@0.95.8
  - @graphql-mesh/types@0.95.8

## 0.87.15

### Patch Changes

- Updated dependencies
  [[`7c509bf2d`](https://github.com/Urigo/graphql-mesh/commit/7c509bf2d9f110ca0da0984d4bed783c3b267458),
  [`c859f220b`](https://github.com/Urigo/graphql-mesh/commit/c859f220bc3f7db125511a7b655c8688efe2b14b),
  [`7c509bf2d`](https://github.com/Urigo/graphql-mesh/commit/7c509bf2d9f110ca0da0984d4bed783c3b267458),
  [`c859f220b`](https://github.com/Urigo/graphql-mesh/commit/c859f220bc3f7db125511a7b655c8688efe2b14b)]:
  - @graphql-mesh/config@0.97.14
  - @graphql-mesh/http@0.96.13
  - @graphql-mesh/runtime@0.96.12

## 0.87.14

### Patch Changes

- [`0ee3c62f9`](https://github.com/Urigo/graphql-mesh/commit/0ee3c62f9c3c3d315e4926666e8881c4d0f46280)
  Thanks [@ardatan](https://github.com/ardatan)! - Register an event listener once for all terminate
  event handlers to prevent \`MaxListenersExceededWarning\`
- Updated dependencies
  [[`2eb8d2d56`](https://github.com/Urigo/graphql-mesh/commit/2eb8d2d561ac8aa2f0aff72b8d39bd88963d464c)]:
  - @graphql-mesh/runtime@0.96.11
  - @graphql-mesh/config@0.97.13
  - @graphql-mesh/http@0.96.12

## 0.87.13

### Patch Changes

- Updated dependencies
  [[`a13969c77`](https://github.com/Urigo/graphql-mesh/commit/a13969c77794c44493d7a9426be7e38a6d673c88)]:
  - @graphql-mesh/types@0.95.7
  - @graphql-mesh/config@0.97.12
  - @graphql-mesh/http@0.96.11
  - @graphql-mesh/runtime@0.96.10
  - @graphql-mesh/store@0.95.7
  - @graphql-mesh/utils@0.95.7

## 0.87.12

### Patch Changes

- Updated dependencies
  [[`482d813a9`](https://github.com/Urigo/graphql-mesh/commit/482d813a9f75935024aa77872125d197f5fca3d0),
  [`482d813a9`](https://github.com/Urigo/graphql-mesh/commit/482d813a9f75935024aa77872125d197f5fca3d0)]:
  - @graphql-mesh/runtime@0.96.9
  - @graphql-mesh/config@0.97.11
  - @graphql-mesh/http@0.96.10

## 0.87.11

### Patch Changes

- Updated dependencies
  [[`41005ff7d`](https://github.com/Urigo/graphql-mesh/commit/41005ff7d240ef7803c7fcca0504aaf84be850b0),
  [`41005ff7d`](https://github.com/Urigo/graphql-mesh/commit/41005ff7d240ef7803c7fcca0504aaf84be850b0)]:
  - @graphql-mesh/http@0.96.9
  - @graphql-mesh/runtime@0.96.8
  - @graphql-mesh/config@0.97.10

## 0.87.10

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.96.7
  - @graphql-mesh/utils@0.95.6
  - @graphql-mesh/config@0.97.9
  - @graphql-mesh/http@0.96.8
  - @graphql-mesh/store@0.95.6
  - @graphql-mesh/types@0.95.6

## 0.87.9

### Patch Changes

- Updated dependencies
  [[`675cc678a`](https://github.com/Urigo/graphql-mesh/commit/675cc678abb4922a7cad1aafd381dabd73721ffe),
  [`675cc678a`](https://github.com/Urigo/graphql-mesh/commit/675cc678abb4922a7cad1aafd381dabd73721ffe),
  [`b8f16a42b`](https://github.com/Urigo/graphql-mesh/commit/b8f16a42bf599723c2e311c47e74f812c6d1b781),
  [`b8f16a42b`](https://github.com/Urigo/graphql-mesh/commit/b8f16a42bf599723c2e311c47e74f812c6d1b781)]:
  - @graphql-mesh/runtime@0.96.6
  - @graphql-mesh/cross-helpers@0.4.1
  - @graphql-mesh/types@0.95.5
  - @graphql-mesh/config@0.97.8
  - @graphql-mesh/http@0.96.7
  - @graphql-mesh/store@0.95.5
  - @graphql-mesh/utils@0.95.5

## 0.87.8

### Patch Changes

- Updated dependencies
  [[`9c49c5f7f`](https://github.com/Urigo/graphql-mesh/commit/9c49c5f7f7aac44f2fe141ad3d895d2e97205b4b),
  [`9c49c5f7f`](https://github.com/Urigo/graphql-mesh/commit/9c49c5f7f7aac44f2fe141ad3d895d2e97205b4b),
  [`625e5d787`](https://github.com/Urigo/graphql-mesh/commit/625e5d7878d44abd7c9d1542bf5cdcd4e37e2411)]:
  - @graphql-mesh/runtime@0.96.5
  - @graphql-mesh/types@0.95.4
  - @graphql-mesh/config@0.97.7
  - @graphql-mesh/http@0.96.6
  - @graphql-mesh/store@0.95.4
  - @graphql-mesh/utils@0.95.4

## 0.87.7

### Patch Changes

- [`a458c88f0`](https://github.com/Urigo/graphql-mesh/commit/a458c88f08e5fc5d6337354d3f781018c736db1f)
  Thanks [@ardatan](https://github.com/ardatan)! - Do not fork processes in production mode if there
  is only one CPU core available

## 0.87.6

### Patch Changes

- [`33ae7a89a`](https://github.com/Urigo/graphql-mesh/commit/33ae7a89a13f40ebbe0a01620e378fe4a914df7f)
  Thanks [@ardatan](https://github.com/ardatan)! - Cleanup and fix SIGKILL issue

- Updated dependencies
  [[`33ae7a89a`](https://github.com/Urigo/graphql-mesh/commit/33ae7a89a13f40ebbe0a01620e378fe4a914df7f)]:
  - @graphql-mesh/types@0.95.3
  - @graphql-mesh/utils@0.95.3
  - @graphql-mesh/config@0.97.6
  - @graphql-mesh/http@0.96.5
  - @graphql-mesh/runtime@0.96.4
  - @graphql-mesh/store@0.95.3

## 0.87.5

### Patch Changes

- [#5928](https://github.com/Urigo/graphql-mesh/pull/5928)
  [`a6f157459`](https://github.com/Urigo/graphql-mesh/commit/a6f157459ff48d52ef22a9327b995b6a82ffbe0e)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`uWebSockets.js@uNetworking/uWebSockets.js#semver:^20` ↗︎](https://www.npmjs.com/package/uWebSockets.js/v/20.0.0)
    (from `uNetworking/uWebSockets.js#v20.31.0`, in `dependencies`)

## 0.87.4

### Patch Changes

- [#5917](https://github.com/Urigo/graphql-mesh/pull/5917)
  [`a5ace966e`](https://github.com/Urigo/graphql-mesh/commit/a5ace966e18fac0ed71fb999078fb86499374ced)
  Thanks [@ardatan](https://github.com/ardatan)! - Performance optimizations for Node.js
  - Fork the cluster worker again when it dies
  - Avoid unnecessary promises
- Updated dependencies
  [[`a5ace966e`](https://github.com/Urigo/graphql-mesh/commit/a5ace966e18fac0ed71fb999078fb86499374ced)]:
  - @graphql-mesh/runtime@0.96.3
  - @graphql-mesh/http@0.96.4
  - @graphql-mesh/config@0.97.5

## 0.87.3

### Patch Changes

- Updated dependencies
  [[`bd011678c`](https://github.com/Urigo/graphql-mesh/commit/bd011678c3811c0812156b3fe95ceada054657a9)]:
  - @graphql-mesh/config@0.97.4

## 0.87.2

### Patch Changes

- Updated dependencies
  [[`afa35c853`](https://github.com/Urigo/graphql-mesh/commit/afa35c853b211a16084a435c5678225bd83765bf)]:
  - @graphql-mesh/config@0.97.3

## 0.87.1

### Patch Changes

- Updated dependencies
  [[`d8da4b282`](https://github.com/Urigo/graphql-mesh/commit/d8da4b282ab15ab6d0ea24c78c172e31fa1170ea)]:
  - @graphql-mesh/runtime@0.96.2
  - @graphql-mesh/types@0.95.2
  - @graphql-mesh/config@0.97.2
  - @graphql-mesh/http@0.96.3
  - @graphql-mesh/store@0.95.2
  - @graphql-mesh/utils@0.95.2

## 0.87.0

### Minor Changes

- [#5790](https://github.com/Urigo/graphql-mesh/pull/5790)
  [`0b998d65b`](https://github.com/Urigo/graphql-mesh/commit/0b998d65bc3190e4a8d0f20a8528fc9ddc4f5f45)
  Thanks [@ardatan](https://github.com/ardatan)! - Use node-libcurl instead of node-http for better
  performance

### Patch Changes

- [#5790](https://github.com/Urigo/graphql-mesh/pull/5790)
  [`0b998d65b`](https://github.com/Urigo/graphql-mesh/commit/0b998d65bc3190e4a8d0f20a8528fc9ddc4f5f45)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Added dependency [`node-libcurl@^3.0.0` ↗︎](https://www.npmjs.com/package/node-libcurl/v/3.0.0)
    (to `dependencies`)

## 0.86.3

### Patch Changes

- [`b2ed6fb5d`](https://github.com/Urigo/graphql-mesh/commit/b2ed6fb5d88267d1e4640026d5a9e9581d5c03cf)
  Thanks [@ardatan](https://github.com/ardatan)! - Disable playground and browser in production

- Updated dependencies
  [[`b2ed6fb5d`](https://github.com/Urigo/graphql-mesh/commit/b2ed6fb5d88267d1e4640026d5a9e9581d5c03cf)]:
  - @graphql-mesh/http@0.96.2

## 0.86.2

### Patch Changes

- [`8af682deb`](https://github.com/Urigo/graphql-mesh/commit/8af682deb0193f6d009dad90743b2d79b1053611)
  Thanks [@ardatan](https://github.com/ardatan)! - Fork in production not development

## 0.86.1

### Patch Changes

- Updated dependencies
  [[`7cdc69e04`](https://github.com/Urigo/graphql-mesh/commit/7cdc69e0454ab99ea5c3b8072ac28da8f81a8796),
  [`7cdc69e04`](https://github.com/Urigo/graphql-mesh/commit/7cdc69e0454ab99ea5c3b8072ac28da8f81a8796)]:
  - @graphql-mesh/runtime@0.96.1
  - @graphql-mesh/types@0.95.1
  - @graphql-mesh/config@0.97.1
  - @graphql-mesh/http@0.96.1
  - @graphql-mesh/store@0.95.1
  - @graphql-mesh/utils@0.95.1

## 0.86.0

### Patch Changes

- Updated dependencies
  [[`bb50c4f94`](https://github.com/Urigo/graphql-mesh/commit/bb50c4f941caa59d69186d1415dce5773596e8bc)]:
  - @graphql-mesh/types@0.95.0
  - @graphql-mesh/config@0.97.0
  - @graphql-mesh/http@0.96.0
  - @graphql-mesh/runtime@0.96.0
  - @graphql-mesh/store@0.95.0
  - @graphql-mesh/utils@0.95.0

## 0.85.6

### Patch Changes

- [`b9ac2eb3b`](https://github.com/Urigo/graphql-mesh/commit/b9ac2eb3bb803f9c390ca57f5c69cf81e197e1ba)
  Thanks [@ardatan](https://github.com/ardatan)! - Enable forking automatically if it is
  \`production\`

- Updated dependencies
  [[`d1310cdff`](https://github.com/Urigo/graphql-mesh/commit/d1310cdff53c53d5342e28b7c0c1af1dd25c6c75)]:
  - @graphql-mesh/utils@0.94.6
  - @graphql-mesh/config@0.96.5
  - @graphql-mesh/http@0.95.4
  - @graphql-mesh/runtime@0.95.4
  - @graphql-mesh/store@0.94.6
  - @graphql-mesh/types@0.94.6

## 0.85.5

### Patch Changes

- Updated dependencies
  [[`e9df70280`](https://github.com/Urigo/graphql-mesh/commit/e9df70280dde671be0cd7e4f443c3aab060227fc)]:
  - @graphql-mesh/config@0.96.4

## 0.85.4

### Patch Changes

- [#5705](https://github.com/Urigo/graphql-mesh/pull/5705)
  [`ffda5a6a8`](https://github.com/Urigo/graphql-mesh/commit/ffda5a6a80baeef6fc21feddffd52222e8e72908)
  Thanks [@ardatan](https://github.com/ardatan)! - Use `json-bigint-patch` only if `BigInt` scalar
  exists in the schema

## 0.85.3

### Patch Changes

- Updated dependencies
  [[`f11e9b307`](https://github.com/Urigo/graphql-mesh/commit/f11e9b307f1336d5ead9a75befdb61de963c6c5b)]:
  - @graphql-mesh/utils@0.94.5
  - @graphql-mesh/config@0.96.3
  - @graphql-mesh/http@0.95.3
  - @graphql-mesh/runtime@0.95.3
  - @graphql-mesh/store@0.94.5
  - @graphql-mesh/types@0.94.5

## 0.85.2

### Patch Changes

- Updated dependencies
  [[`52673c705`](https://github.com/Urigo/graphql-mesh/commit/52673c7054a677908902e9249bc7e701923ff1b3),
  [`ff1678eea`](https://github.com/Urigo/graphql-mesh/commit/ff1678eeabec67edaa4991b938ef81437cd9361e)]:
  - @graphql-mesh/store@0.94.4
  - @graphql-mesh/types@0.94.4
  - @graphql-mesh/config@0.96.2
  - @graphql-mesh/http@0.95.2
  - @graphql-mesh/runtime@0.95.2
  - @graphql-mesh/utils@0.94.4

## 0.85.1

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/runtime@0.95.1
  - @graphql-mesh/utils@0.94.3
  - @graphql-mesh/config@0.96.1
  - @graphql-mesh/http@0.95.1
  - @graphql-mesh/store@0.94.3
  - @graphql-mesh/types@0.94.3

## 0.85.0

### Minor Changes

- [#4724](https://github.com/Urigo/graphql-mesh/pull/4724)
  [`191f1cc88`](https://github.com/Urigo/graphql-mesh/commit/191f1cc88cdfa6f0ca5b735fbe8677bc2679c9e7)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - Supply WebSocket `connectionParams` to
  operation context and introduce `connectionParams` option for graphql handler

### Patch Changes

- Updated dependencies
  [[`191f1cc88`](https://github.com/Urigo/graphql-mesh/commit/191f1cc88cdfa6f0ca5b735fbe8677bc2679c9e7)]:
  - @graphql-mesh/runtime@0.95.0
  - @graphql-mesh/config@0.96.0
  - @graphql-mesh/http@0.95.0

## 0.84.0

### Minor Changes

- [#5632](https://github.com/Urigo/graphql-mesh/pull/5632)
  [`989b55571`](https://github.com/Urigo/graphql-mesh/commit/989b55571aeb3f788926e96e1276fa91b7a649b6)
  Thanks [@ardatan](https://github.com/ardatan)! - Persisted Operations

### Patch Changes

- [#5633](https://github.com/Urigo/graphql-mesh/pull/5633)
  [`d0d4917f4`](https://github.com/Urigo/graphql-mesh/commit/d0d4917f405d7d6acfba62abef38909e1398ce7c)
  Thanks [@ardatan](https://github.com/ardatan)! - Request Batching on the gateway

- Updated dependencies
  [[`989b55571`](https://github.com/Urigo/graphql-mesh/commit/989b55571aeb3f788926e96e1276fa91b7a649b6),
  [`d0d4917f4`](https://github.com/Urigo/graphql-mesh/commit/d0d4917f405d7d6acfba62abef38909e1398ce7c),
  [`989b55571`](https://github.com/Urigo/graphql-mesh/commit/989b55571aeb3f788926e96e1276fa91b7a649b6)]:
  - @graphql-mesh/config@0.95.0
  - @graphql-mesh/types@0.94.2
  - @graphql-mesh/http@0.94.5
  - @graphql-mesh/runtime@0.94.2
  - @graphql-mesh/store@0.94.2
  - @graphql-mesh/utils@0.94.2

## 0.83.6

### Patch Changes

- Updated dependencies
  [[`b85a5b1d3`](https://github.com/Urigo/graphql-mesh/commit/b85a5b1d37f4d1c778c6a3527fe60e39fb8b3e94)]:
  - @graphql-mesh/store@0.94.1
  - @graphql-mesh/config@0.94.1
  - @graphql-mesh/types@0.94.1
  - @graphql-mesh/http@0.94.4
  - @graphql-mesh/runtime@0.94.1
  - @graphql-mesh/utils@0.94.1

## 0.83.5

### Patch Changes

- Updated dependencies
  [[`5c0434f36`](https://github.com/Urigo/graphql-mesh/commit/5c0434f3696065e1d4e4d9b70bd7b4628872af1c)]:
  - @graphql-mesh/http@0.94.3

## 0.83.4

### Patch Changes

- Updated dependencies
  [[`b57decd3a`](https://github.com/Urigo/graphql-mesh/commit/b57decd3a4f185ba55e7afdcd5789be94b4df75e)]:
  - @graphql-mesh/http@0.94.2

## 0.83.3

### Patch Changes

- [`9352ebc22`](https://github.com/Urigo/graphql-mesh/commit/9352ebc22159d5f0b8eaca1fc5dd1ff73f780a25)
  Thanks [@ardatan](https://github.com/ardatan)! - Load uWS.js dynamically

## 0.83.2

### Patch Changes

- [`98a5ccc55`](https://github.com/Urigo/graphql-mesh/commit/98a5ccc55eb68f4e45acc134573c3baa36dc6aae)
  Thanks [@ardatan](https://github.com/ardatan)! - Update packages

## 0.83.1

### Patch Changes

- [`f38106e67`](https://github.com/Urigo/graphql-mesh/commit/f38106e6708c7b3e47975d8b5898a598117c9f7b)
  Thanks [@ardatan](https://github.com/ardatan)! - Bump whatwg-node

- Updated dependencies
  [[`f38106e67`](https://github.com/Urigo/graphql-mesh/commit/f38106e6708c7b3e47975d8b5898a598117c9f7b)]:
  - @graphql-mesh/http@0.94.1

## 0.83.0

### Minor Changes

- [#5421](https://github.com/Urigo/graphql-mesh/pull/5421)
  [`7fcc4e566`](https://github.com/Urigo/graphql-mesh/commit/7fcc4e566a4fbba5dd6ecb248ddfb95e4c270417)
  Thanks [@ardatan](https://github.com/ardatan)! - Use uWebSockets as HTTP Server implementation

- [#5449](https://github.com/Urigo/graphql-mesh/pull/5449)
  [`ef520d91e`](https://github.com/Urigo/graphql-mesh/commit/ef520d91e6d1800ed63ef016ed74084261788371)
  Thanks [@ardatan](https://github.com/ardatan)! - Drop Node 14 support and require Node 16 or
  higher

### Patch Changes

- [#5421](https://github.com/Urigo/graphql-mesh/pull/5421)
  [`7fcc4e566`](https://github.com/Urigo/graphql-mesh/commit/7fcc4e566a4fbba5dd6ecb248ddfb95e4c270417)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Added dependency
    [`uWebSockets.js@uNetworking/uWebSockets.js#v20.24.0` ↗︎](https://www.npmjs.com/package/uWebSockets.js/v/20.24.0)
    (to `dependencies`)
  - Removed dependency [`ws@^8.13.0` ↗︎](https://www.npmjs.com/package/ws/v/8.13.0) (from
    `dependencies`)

- [#5446](https://github.com/Urigo/graphql-mesh/pull/5446)
  [`e881ea609`](https://github.com/Urigo/graphql-mesh/commit/e881ea609a1d355356c1dc04c7a42b00b6e86e0d)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.0.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.0.0)
    (from `^9.2.1`, in `dependencies`)

- [#5461](https://github.com/Urigo/graphql-mesh/pull/5461)
  [`9069d6cba`](https://github.com/Urigo/graphql-mesh/commit/9069d6cba952b8d7786b375011db04642af67715)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/core@^4.0.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/core/v/4.0.0)
    (from `^3.1.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typed-document-node@^5.0.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typed-document-node/v/5.0.0)
    (from `^4.0.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript@^4.0.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/4.0.0)
    (from `^3.0.4`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-operations@^4.0.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-operations/v/4.0.0)
    (from `^3.0.4`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-resolvers@^4.0.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-resolvers/v/4.0.0)
    (from `^3.2.1`, in `dependencies`)

- [#5495](https://github.com/Urigo/graphql-mesh/pull/5495)
  [`4afa13c2f`](https://github.com/Urigo/graphql-mesh/commit/4afa13c2fbc5038a83eda24dd832960a99c880b3)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`uWebSockets.js@uNetworking/uWebSockets.js#v20.30.0` ↗︎](https://www.npmjs.com/package/uWebSockets.js/v/20.30.0)
    (from `uNetworking/uWebSockets.js#v20.24.0`, in `dependencies`)

- [#5465](https://github.com/Urigo/graphql-mesh/pull/5465)
  [`317e4f00e`](https://github.com/Urigo/graphql-mesh/commit/317e4f00e45448d2e3d2d890aefaebcc8ca87fba)
  Thanks [@ardatan](https://github.com/ardatan)! - Drop FETS and whatwg-node/server directly

- Updated dependencies
  [[`7fcc4e566`](https://github.com/Urigo/graphql-mesh/commit/7fcc4e566a4fbba5dd6ecb248ddfb95e4c270417),
  [`e881ea609`](https://github.com/Urigo/graphql-mesh/commit/e881ea609a1d355356c1dc04c7a42b00b6e86e0d),
  [`bc438f835`](https://github.com/Urigo/graphql-mesh/commit/bc438f83549599a544d956ccbb931cf44fb834f4),
  [`b52b4c7c1`](https://github.com/Urigo/graphql-mesh/commit/b52b4c7c1133a9904080c344dcb5140c1af67f2a),
  [`e881ea609`](https://github.com/Urigo/graphql-mesh/commit/e881ea609a1d355356c1dc04c7a42b00b6e86e0d),
  [`f6867b62a`](https://github.com/Urigo/graphql-mesh/commit/f6867b62a003c060afde88212603bcee18084ff3),
  [`317e4f00e`](https://github.com/Urigo/graphql-mesh/commit/317e4f00e45448d2e3d2d890aefaebcc8ca87fba),
  [`4afa13c2f`](https://github.com/Urigo/graphql-mesh/commit/4afa13c2fbc5038a83eda24dd832960a99c880b3),
  [`6f22ed875`](https://github.com/Urigo/graphql-mesh/commit/6f22ed875707a2c6616ecbc48516b095f89351da),
  [`7fcc4e566`](https://github.com/Urigo/graphql-mesh/commit/7fcc4e566a4fbba5dd6ecb248ddfb95e4c270417),
  [`e881ea609`](https://github.com/Urigo/graphql-mesh/commit/e881ea609a1d355356c1dc04c7a42b00b6e86e0d),
  [`bc438f835`](https://github.com/Urigo/graphql-mesh/commit/bc438f83549599a544d956ccbb931cf44fb834f4),
  [`b52b4c7c1`](https://github.com/Urigo/graphql-mesh/commit/b52b4c7c1133a9904080c344dcb5140c1af67f2a),
  [`e881ea609`](https://github.com/Urigo/graphql-mesh/commit/e881ea609a1d355356c1dc04c7a42b00b6e86e0d),
  [`e881ea609`](https://github.com/Urigo/graphql-mesh/commit/e881ea609a1d355356c1dc04c7a42b00b6e86e0d),
  [`4296a55f4`](https://github.com/Urigo/graphql-mesh/commit/4296a55f4a6fb1c8e1701403cfe88067255ae9b7),
  [`e881ea609`](https://github.com/Urigo/graphql-mesh/commit/e881ea609a1d355356c1dc04c7a42b00b6e86e0d),
  [`317e4f00e`](https://github.com/Urigo/graphql-mesh/commit/317e4f00e45448d2e3d2d890aefaebcc8ca87fba),
  [`01fb0cc85`](https://github.com/Urigo/graphql-mesh/commit/01fb0cc858dfbf2cd931d1b08b0749a0b82b232c),
  [`ef520d91e`](https://github.com/Urigo/graphql-mesh/commit/ef520d91e6d1800ed63ef016ed74084261788371)]:
  - @graphql-mesh/config@0.94.0
  - @graphql-mesh/cross-helpers@0.4.0
  - @graphql-mesh/http@0.94.0
  - @graphql-mesh/runtime@0.94.0
  - @graphql-mesh/store@0.94.0
  - @graphql-mesh/types@0.94.0
  - @graphql-mesh/utils@0.94.0

## 0.82.35

### Patch Changes

- [#5365](https://github.com/Urigo/graphql-mesh/pull/5365)
  [`1dd9a6940`](https://github.com/Urigo/graphql-mesh/commit/1dd9a694092094c7f00c6ca53686becadee62cb8)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/core@^3.1.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/core/v/3.1.0)
    (from `3.1.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typed-document-node@^4.0.1` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typed-document-node/v/4.0.1)
    (from `4.0.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript@^3.0.4` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/3.0.4)
    (from `3.0.4`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-generic-sdk@^3.1.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-generic-sdk/v/3.1.0)
    (from `3.1.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-operations@^3.0.4` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-operations/v/3.0.4)
    (from `3.0.4`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-resolvers@^3.2.1` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-resolvers/v/3.2.1)
    (from `3.2.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/config@^0.93.0` ↗︎](https://www.npmjs.com/package/@graphql-mesh/config/v/0.93.0)
    (from `11.0.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/cross-helpers@^0.3.4` ↗︎](https://www.npmjs.com/package/@graphql-mesh/cross-helpers/v/0.3.4)
    (from `0.3.4`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/http@^0.93.0` ↗︎](https://www.npmjs.com/package/@graphql-mesh/http/v/0.93.0)
    (from `1.0.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/runtime@^0.93.0` ↗︎](https://www.npmjs.com/package/@graphql-mesh/runtime/v/0.93.0)
    (from `1.0.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/store@^0.93.0` ↗︎](https://www.npmjs.com/package/@graphql-mesh/store/v/0.93.0)
    (from `1.0.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/types@^0.93.0` ↗︎](https://www.npmjs.com/package/@graphql-mesh/types/v/0.93.0)
    (from `1.0.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/utils@^0.93.0` ↗︎](https://www.npmjs.com/package/@graphql-mesh/utils/v/0.93.0)
    (from `1.0.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@^9.2.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/9.2.1)
    (from `9.2.1`, in `dependencies`)
  - Updated dependency [`ajv@^8.12.0` ↗︎](https://www.npmjs.com/package/ajv/v/8.12.0) (from `8.12.0`,
    in `dependencies`)
  - Updated dependency [`change-case@^4.1.2` ↗︎](https://www.npmjs.com/package/change-case/v/4.1.2)
    (from `4.1.2`, in `dependencies`)
  - Updated dependency [`cosmiconfig@^8.1.3` ↗︎](https://www.npmjs.com/package/cosmiconfig/v/8.1.3)
    (from `8.1.3`, in `dependencies`)
  - Updated dependency [`dnscache@^1.0.2` ↗︎](https://www.npmjs.com/package/dnscache/v/1.0.2) (from
    `1.0.2`, in `dependencies`)
  - Updated dependency [`dotenv@^16.0.3` ↗︎](https://www.npmjs.com/package/dotenv/v/16.0.3) (from
    `16.0.3`, in `dependencies`)
  - Updated dependency
    [`graphql-import-node@^0.0.5` ↗︎](https://www.npmjs.com/package/graphql-import-node/v/0.0.5)
    (from `0.0.5`, in `dependencies`)
  - Updated dependency [`graphql-ws@^5.12.1` ↗︎](https://www.npmjs.com/package/graphql-ws/v/5.12.1)
    (from `5.12.1`, in `dependencies`)
  - Updated dependency
    [`json-bigint-patch@^0.0.8` ↗︎](https://www.npmjs.com/package/json-bigint-patch/v/0.0.8) (from
    `0.0.8`, in `dependencies`)
  - Updated dependency [`json5@^2.2.3` ↗︎](https://www.npmjs.com/package/json5/v/2.2.3) (from
    `2.2.3`, in `dependencies`)
  - Updated dependency [`mkdirp@^3.0.0` ↗︎](https://www.npmjs.com/package/mkdirp/v/3.0.0) (from
    `3.0.0`, in `dependencies`)
  - Updated dependency [`open@^7.4.2` ↗︎](https://www.npmjs.com/package/open/v/7.4.2) (from `7.4.2`,
    in `dependencies`)
  - Updated dependency [`pascal-case@^3.1.2` ↗︎](https://www.npmjs.com/package/pascal-case/v/3.1.2)
    (from `3.1.2`, in `dependencies`)
  - Updated dependency [`rimraf@^5.0.0` ↗︎](https://www.npmjs.com/package/rimraf/v/5.0.0) (from
    `5.0.0`, in `dependencies`)
  - Updated dependency [`ts-node@^10.9.1` ↗︎](https://www.npmjs.com/package/ts-node/v/10.9.1) (from
    `10.9.1`, in `dependencies`)
  - Updated dependency
    [`tsconfig-paths@^4.2.0` ↗︎](https://www.npmjs.com/package/tsconfig-paths/v/4.2.0) (from `4.2.0`,
    in `dependencies`)
  - Updated dependency [`typescript@^5.0.4` ↗︎](https://www.npmjs.com/package/typescript/v/5.0.4)
    (from `5.0.4`, in `dependencies`)
  - Updated dependency [`ws@^8.13.0` ↗︎](https://www.npmjs.com/package/ws/v/8.13.0) (from `8.13.0`,
    in `dependencies`)
  - Updated dependency [`yargs@^17.7.1` ↗︎](https://www.npmjs.com/package/yargs/v/17.7.1) (from
    `17.7.1`, in `dependencies`)
- Updated dependencies
  [[`1dd9a6940`](https://github.com/Urigo/graphql-mesh/commit/1dd9a694092094c7f00c6ca53686becadee62cb8),
  [`1dd9a6940`](https://github.com/Urigo/graphql-mesh/commit/1dd9a694092094c7f00c6ca53686becadee62cb8),
  [`1dd9a6940`](https://github.com/Urigo/graphql-mesh/commit/1dd9a694092094c7f00c6ca53686becadee62cb8),
  [`1dd9a6940`](https://github.com/Urigo/graphql-mesh/commit/1dd9a694092094c7f00c6ca53686becadee62cb8),
  [`1dd9a6940`](https://github.com/Urigo/graphql-mesh/commit/1dd9a694092094c7f00c6ca53686becadee62cb8),
  [`1dd9a6940`](https://github.com/Urigo/graphql-mesh/commit/1dd9a694092094c7f00c6ca53686becadee62cb8)]:
  - @graphql-mesh/config@0.93.1
  - @graphql-mesh/http@0.93.1
  - @graphql-mesh/runtime@0.93.1
  - @graphql-mesh/store@0.93.1
  - @graphql-mesh/types@0.93.1
  - @graphql-mesh/utils@0.93.1

## 0.82.34

### Patch Changes

- [#5345](https://github.com/Urigo/graphql-mesh/pull/5345)
  [`0da46e1e6`](https://github.com/Urigo/graphql-mesh/commit/0da46e1e6de9d9f49e1a4444784689a992f4e678)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typed-document-node@4.0.1` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typed-document-node/v/4.0.1)
    (from `4.0.0`, in `dependencies`)

- [#5354](https://github.com/Urigo/graphql-mesh/pull/5354)
  [`8b5bf6107`](https://github.com/Urigo/graphql-mesh/commit/8b5bf6107d73a01a805352e266636c1bd195174e)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typescript@3.0.4` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/3.0.4)
    (from `3.0.3`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-operations@3.0.4` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-operations/v/3.0.4)
    (from `3.0.3`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-resolvers@3.2.1` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-resolvers/v/3.2.1)
    (from `3.2.0`, in `dependencies`)
- Updated dependencies
  [[`0da46e1e6`](https://github.com/Urigo/graphql-mesh/commit/0da46e1e6de9d9f49e1a4444784689a992f4e678),
  [`cff645677`](https://github.com/Urigo/graphql-mesh/commit/cff645677c680e248ed718e5bb98ece5a41f9c0f),
  [`cff645677`](https://github.com/Urigo/graphql-mesh/commit/cff645677c680e248ed718e5bb98ece5a41f9c0f),
  [`cff645677`](https://github.com/Urigo/graphql-mesh/commit/cff645677c680e248ed718e5bb98ece5a41f9c0f),
  [`72fe781c1`](https://github.com/Urigo/graphql-mesh/commit/72fe781c15f20ad2af792b8245aedfdcc742e048),
  [`a597261db`](https://github.com/Urigo/graphql-mesh/commit/a597261dbb4f18c47bf7323695e853950ae500df)]:
  - @graphql-mesh/http@1.0.0
  - @graphql-mesh/runtime@1.0.0
  - @graphql-mesh/types@1.0.0
  - @graphql-mesh/utils@1.0.0
  - @graphql-mesh/config@11.0.0
  - @graphql-mesh/store@1.0.0

## 0.82.33

### Patch Changes

- [#5313](https://github.com/Urigo/graphql-mesh/pull/5313)
  [`392dc0f98`](https://github.com/Urigo/graphql-mesh/commit/392dc0f9828fa0ecf3d7047018dbbb60fcc82634)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`typescript@5.0.4` ↗︎](https://www.npmjs.com/package/typescript/v/5.0.4)
    (from `5.0.3`, in `dependencies`)

- [#5317](https://github.com/Urigo/graphql-mesh/pull/5317)
  [`6677bb2cc`](https://github.com/Urigo/graphql-mesh/commit/6677bb2ccf617e537fddb3c83c73d311621115d8)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`mkdirp@3.0.0` ↗︎](https://www.npmjs.com/package/mkdirp/v/3.0.0) (from
    `2.1.6`, in `dependencies`)

- [#5318](https://github.com/Urigo/graphql-mesh/pull/5318)
  [`897cc09f2`](https://github.com/Urigo/graphql-mesh/commit/897cc09f25b8fa56b3b9cee258edef912801e1fa)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`rimraf@5.0.0` ↗︎](https://www.npmjs.com/package/rimraf/v/5.0.0) (from
    `4.4.1`, in `dependencies`)
- Updated dependencies
  [[`0d73b3f71`](https://github.com/Urigo/graphql-mesh/commit/0d73b3f71e847d751eea130df62d795c3b06a192),
  [`0d73b3f71`](https://github.com/Urigo/graphql-mesh/commit/0d73b3f71e847d751eea130df62d795c3b06a192),
  [`0d73b3f71`](https://github.com/Urigo/graphql-mesh/commit/0d73b3f71e847d751eea130df62d795c3b06a192),
  [`0d73b3f71`](https://github.com/Urigo/graphql-mesh/commit/0d73b3f71e847d751eea130df62d795c3b06a192),
  [`0d73b3f71`](https://github.com/Urigo/graphql-mesh/commit/0d73b3f71e847d751eea130df62d795c3b06a192),
  [`ed2232e71`](https://github.com/Urigo/graphql-mesh/commit/ed2232e715c1dadc3817d8b3b469f75ddbae6ac6)]:
  - @graphql-mesh/config@10.1.16
  - @graphql-mesh/http@0.3.29
  - @graphql-mesh/runtime@0.46.24
  - @graphql-mesh/types@0.91.15
  - @graphql-mesh/utils@0.43.23

## 0.82.32

### Patch Changes

- Updated dependencies
  [[`20de686dc`](https://github.com/Urigo/graphql-mesh/commit/20de686dcd414112c841cd2c11b1567b82bee134),
  [`3926ac41a`](https://github.com/Urigo/graphql-mesh/commit/3926ac41ac3405ea352b5a945d33770c5bf5d3c2),
  [`20de686dc`](https://github.com/Urigo/graphql-mesh/commit/20de686dcd414112c841cd2c11b1567b82bee134),
  [`3926ac41a`](https://github.com/Urigo/graphql-mesh/commit/3926ac41ac3405ea352b5a945d33770c5bf5d3c2),
  [`20de686dc`](https://github.com/Urigo/graphql-mesh/commit/20de686dcd414112c841cd2c11b1567b82bee134),
  [`3926ac41a`](https://github.com/Urigo/graphql-mesh/commit/3926ac41ac3405ea352b5a945d33770c5bf5d3c2),
  [`5da7fbcb1`](https://github.com/Urigo/graphql-mesh/commit/5da7fbcb1eb5968b085573aedabdfa196f569f39)]:
  - @graphql-mesh/runtime@0.46.23
  - @graphql-mesh/types@0.91.14
  - @graphql-mesh/utils@0.43.22
  - @graphql-mesh/config@10.1.15
  - @graphql-mesh/http@0.3.28

## 0.82.31

### Patch Changes

- [#5146](https://github.com/Urigo/graphql-mesh/pull/5146)
  [`676e3ffc4`](https://github.com/Urigo/graphql-mesh/commit/676e3ffc4fe90550f69a709bbaf725815f1d50bd)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typescript@3.0.2` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/3.0.2)
    (from `3.0.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-generic-sdk@3.1.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-generic-sdk/v/3.1.0)
    (from `3.0.4`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-operations@3.0.2` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-operations/v/3.0.2)
    (from `3.0.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-resolvers@3.1.1` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-resolvers/v/3.1.1)
    (from `3.0.0`, in `dependencies`)

- [#5268](https://github.com/Urigo/graphql-mesh/pull/5268)
  [`1a047374e`](https://github.com/Urigo/graphql-mesh/commit/1a047374ef480dc6e2e314597a1aab4443aa3ea1)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`typescript@5.0.3` ↗︎](https://www.npmjs.com/package/typescript/v/5.0.3)
    (from `5.0.2`, in `dependencies`)

- [#5269](https://github.com/Urigo/graphql-mesh/pull/5269)
  [`b0c21c065`](https://github.com/Urigo/graphql-mesh/commit/b0c21c0650ef907b2276fba0642c6c61fde2caf3)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`tsconfig-paths@4.2.0` ↗︎](https://www.npmjs.com/package/tsconfig-paths/v/4.2.0) (from `4.1.2`,
    in `dependencies`)

- [#5283](https://github.com/Urigo/graphql-mesh/pull/5283)
  [`c494c6f5a`](https://github.com/Urigo/graphql-mesh/commit/c494c6f5aa7e29cca117c4b172b83e6fd9469c95)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`graphql-ws@5.12.1` ↗︎](https://www.npmjs.com/package/graphql-ws/v/5.12.1)
    (from `5.12.0`, in `dependencies`)

- [#5288](https://github.com/Urigo/graphql-mesh/pull/5288)
  [`4aa89fb3c`](https://github.com/Urigo/graphql-mesh/commit/4aa89fb3c9df2189d36cd12dd642aafc08286a8b)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typescript@3.0.3` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/3.0.3)
    (from `3.0.2`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-operations@3.0.3` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-operations/v/3.0.3)
    (from `3.0.2`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-resolvers@3.2.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-resolvers/v/3.2.0)
    (from `3.1.1`, in `dependencies`)

- [#5289](https://github.com/Urigo/graphql-mesh/pull/5289)
  [`e0ac81b9d`](https://github.com/Urigo/graphql-mesh/commit/e0ac81b9deba88c77b6ddeebaf1466aa0bd7f74b)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typed-document-node@4.0.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typed-document-node/v/4.0.0)
    (from `3.0.2`, in `dependencies`)
- Updated dependencies
  [[`5156add74`](https://github.com/Urigo/graphql-mesh/commit/5156add74c011b7cfcdc5f56245676d327153229),
  [`870de5dae`](https://github.com/Urigo/graphql-mesh/commit/870de5dae08a7e43d9aa0f52d5d504cffb4d8fc8),
  [`870de5dae`](https://github.com/Urigo/graphql-mesh/commit/870de5dae08a7e43d9aa0f52d5d504cffb4d8fc8),
  [`aea134764`](https://github.com/Urigo/graphql-mesh/commit/aea1347645c322437ed6ccfadabcfc23065bc9c8),
  [`a1e08193b`](https://github.com/Urigo/graphql-mesh/commit/a1e08193be3ac8cab5f6f8c84025f934134369b6),
  [`6aa7da6f8`](https://github.com/Urigo/graphql-mesh/commit/6aa7da6f8492adb1af5598e501d089b7b008637a)]:
  - @graphql-mesh/http@0.3.27
  - @graphql-mesh/runtime@0.46.22
  - @graphql-mesh/types@0.91.13
  - @graphql-mesh/utils@0.43.21
  - @graphql-mesh/config@10.1.14

## 0.82.30

### Patch Changes

- Updated dependencies
  [[`c90eb5ac6`](https://github.com/Urigo/graphql-mesh/commit/c90eb5ac631507de1f49db68ca681193cc5a20b5)]:
  - @graphql-mesh/cross-helpers@0.3.4
  - @graphql-mesh/runtime@0.46.21
  - @graphql-mesh/config@10.1.13
  - @graphql-mesh/store@0.9.20
  - @graphql-mesh/types@0.91.12
  - @graphql-mesh/utils@0.43.20
  - @graphql-mesh/http@0.3.26

## 0.82.29

### Patch Changes

- [#5192](https://github.com/Urigo/graphql-mesh/pull/5192)
  [`7e7096695`](https://github.com/Urigo/graphql-mesh/commit/7e709669564fa427332b8af00bc66234485f3d54)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typed-document-node@3.0.2` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typed-document-node/v/3.0.2)
    (from `3.0.1`, in `dependencies`)
  - Updated dependency [`cosmiconfig@8.1.3` ↗︎](https://www.npmjs.com/package/cosmiconfig/v/8.1.3)
    (from `8.1.0`, in `dependencies`)
  - Updated dependency [`graphql-ws@5.12.0` ↗︎](https://www.npmjs.com/package/graphql-ws/v/5.12.0)
    (from `5.11.3`, in `dependencies`)
  - Updated dependency [`mkdirp@2.1.5` ↗︎](https://www.npmjs.com/package/mkdirp/v/2.1.5) (from
    `2.1.3`, in `dependencies`)
  - Updated dependency [`rimraf@4.4.0` ↗︎](https://www.npmjs.com/package/rimraf/v/4.4.0) (from
    `4.1.2`, in `dependencies`)
  - Updated dependency [`ws@8.13.0` ↗︎](https://www.npmjs.com/package/ws/v/8.13.0) (from `8.12.1`, in
    `dependencies`)

- [#5248](https://github.com/Urigo/graphql-mesh/pull/5248)
  [`52e6693e6`](https://github.com/Urigo/graphql-mesh/commit/52e6693e672a2975d0f4fdc27f0796453bb50cda)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`mkdirp@2.1.6` ↗︎](https://www.npmjs.com/package/mkdirp/v/2.1.6) (from
    `2.1.5`, in `dependencies`)
  - Updated dependency [`rimraf@4.4.1` ↗︎](https://www.npmjs.com/package/rimraf/v/4.4.1) (from
    `4.4.0`, in `dependencies`)

- [#5235](https://github.com/Urigo/graphql-mesh/pull/5235)
  [`2987413b0`](https://github.com/Urigo/graphql-mesh/commit/2987413b0150835859480d07cf386c32beb35bec)
  Thanks [@ardatan](https://github.com/ardatan)! - Allow users to change the artifacts directory
  name instead of `.mesh`

- [#5249](https://github.com/Urigo/graphql-mesh/pull/5249)
  [`9854f62b1`](https://github.com/Urigo/graphql-mesh/commit/9854f62b16981308247c0aeacd1724498e9e9963)
  Thanks [@ardatan](https://github.com/ardatan)! - Fix module import issues

- Updated dependencies
  [[`7e7096695`](https://github.com/Urigo/graphql-mesh/commit/7e709669564fa427332b8af00bc66234485f3d54),
  [`7e7096695`](https://github.com/Urigo/graphql-mesh/commit/7e709669564fa427332b8af00bc66234485f3d54),
  [`7e7096695`](https://github.com/Urigo/graphql-mesh/commit/7e709669564fa427332b8af00bc66234485f3d54),
  [`7e7096695`](https://github.com/Urigo/graphql-mesh/commit/7e709669564fa427332b8af00bc66234485f3d54),
  [`9854f62b1`](https://github.com/Urigo/graphql-mesh/commit/9854f62b16981308247c0aeacd1724498e9e9963)]:
  - @graphql-mesh/config@10.1.12
  - @graphql-mesh/http@0.3.25
  - @graphql-mesh/runtime@0.46.20
  - @graphql-mesh/types@0.91.11
  - @graphql-mesh/store@0.9.19
  - @graphql-mesh/utils@0.43.19

## 0.82.28

### Patch Changes

- Updated dependencies
  [[`3f658a771`](https://github.com/Urigo/graphql-mesh/commit/3f658a7711cd68bc7451c1494699c5ffb8e919ce),
  [`3f658a771`](https://github.com/Urigo/graphql-mesh/commit/3f658a7711cd68bc7451c1494699c5ffb8e919ce),
  [`3f658a771`](https://github.com/Urigo/graphql-mesh/commit/3f658a7711cd68bc7451c1494699c5ffb8e919ce)]:
  - @graphql-mesh/config@10.1.11
  - @graphql-mesh/runtime@0.46.19
  - @graphql-mesh/utils@0.43.18
  - @graphql-mesh/http@0.3.24
  - @graphql-mesh/store@0.9.18
  - @graphql-mesh/types@0.91.10

## 0.82.27

### Patch Changes

- Updated dependencies
  [[`a272fdbca`](https://github.com/Urigo/graphql-mesh/commit/a272fdbca655b17119fb1dcb1c44498f387b1edc)]:
  - @graphql-mesh/types@0.91.9
  - @graphql-mesh/config@10.1.10
  - @graphql-mesh/http@0.3.23
  - @graphql-mesh/runtime@0.46.18
  - @graphql-mesh/store@0.9.17
  - @graphql-mesh/utils@0.43.17

## 0.82.26

### Patch Changes

- [`b86d420d4`](https://github.com/Urigo/graphql-mesh/commit/b86d420d4fdf1132f3485c35087aaecbce45a728)
  Thanks [@ardatan](https://github.com/ardatan)! - Ignore changes for default directives

- Updated dependencies
  [[`b86d420d4`](https://github.com/Urigo/graphql-mesh/commit/b86d420d4fdf1132f3485c35087aaecbce45a728)]:
  - @graphql-mesh/store@0.9.16
  - @graphql-mesh/config@10.1.9
  - @graphql-mesh/types@0.91.8
  - @graphql-mesh/http@0.3.22
  - @graphql-mesh/runtime@0.46.17
  - @graphql-mesh/utils@0.43.16

## 0.82.25

### Patch Changes

- Updated dependencies
  [[`fa2c010c1`](https://github.com/Urigo/graphql-mesh/commit/fa2c010c13f95ce401c345a1330d8fddabeebc17)]:
  - @graphql-mesh/utils@0.43.15
  - @graphql-mesh/config@10.1.8
  - @graphql-mesh/http@0.3.21
  - @graphql-mesh/runtime@0.46.16
  - @graphql-mesh/store@0.9.15
  - @graphql-mesh/types@0.91.7

## 0.82.24

### Patch Changes

- [#5183](https://github.com/Urigo/graphql-mesh/pull/5183)
  [`0b438c329`](https://github.com/Urigo/graphql-mesh/commit/0b438c32950f524db65163d67f6a64f451214391)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/core@3.1.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/core/v/3.1.0)
    (from `3.0.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typed-document-node@3.0.1` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typed-document-node/v/3.0.1)
    (from `3.0.0`, in `dependencies`)
  - Updated dependency [`cosmiconfig@8.1.0` ↗︎](https://www.npmjs.com/package/cosmiconfig/v/8.1.0)
    (from `8.0.0`, in `dependencies`)
  - Updated dependency [`yargs@17.7.1` ↗︎](https://www.npmjs.com/package/yargs/v/17.7.1) (from
    `17.7.0`, in `dependencies`)
- Updated dependencies
  [[`7def5adae`](https://github.com/Urigo/graphql-mesh/commit/7def5adae9e1cab3597320731ca6767bde5c04a1),
  [`ab08c2af5`](https://github.com/Urigo/graphql-mesh/commit/ab08c2af559aee4ee009c1bafceab7f5d1e87321),
  [`ab08c2af5`](https://github.com/Urigo/graphql-mesh/commit/ab08c2af559aee4ee009c1bafceab7f5d1e87321),
  [`0b438c329`](https://github.com/Urigo/graphql-mesh/commit/0b438c32950f524db65163d67f6a64f451214391),
  [`7def5adae`](https://github.com/Urigo/graphql-mesh/commit/7def5adae9e1cab3597320731ca6767bde5c04a1),
  [`ab08c2af5`](https://github.com/Urigo/graphql-mesh/commit/ab08c2af559aee4ee009c1bafceab7f5d1e87321),
  [`0b438c329`](https://github.com/Urigo/graphql-mesh/commit/0b438c32950f524db65163d67f6a64f451214391),
  [`0b438c329`](https://github.com/Urigo/graphql-mesh/commit/0b438c32950f524db65163d67f6a64f451214391),
  [`0b438c329`](https://github.com/Urigo/graphql-mesh/commit/0b438c32950f524db65163d67f6a64f451214391)]:
  - @graphql-mesh/config@10.1.7
  - @graphql-mesh/http@0.3.20
  - @graphql-mesh/runtime@0.46.15
  - @graphql-mesh/types@0.91.6
  - @graphql-mesh/utils@0.43.14
  - @graphql-mesh/store@0.9.14

## 0.82.23

### Patch Changes

- [#5156](https://github.com/Urigo/graphql-mesh/pull/5156)
  [`f268e0c50`](https://github.com/Urigo/graphql-mesh/commit/f268e0c50e2cff9344070bad6541162f425e8600)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`yargs@17.7.0` ↗︎](https://www.npmjs.com/package/yargs/v/17.7.0) (from
    `17.6.2`, in `dependencies`)

## 0.82.22

### Patch Changes

- [#5153](https://github.com/Urigo/graphql-mesh/pull/5153)
  [`5c19f8d6f`](https://github.com/Urigo/graphql-mesh/commit/5c19f8d6f79f2d9bfbeb6458c8dc7a1729c37db9)
  Thanks [@ardatan](https://github.com/ardatan)! - Fix `createBuiltMeshHTTPHandler`'s context
  generic

- Updated dependencies
  [[`95d93e7c1`](https://github.com/Urigo/graphql-mesh/commit/95d93e7c140c2995b37e9d822aa3fe4e24ed2e78),
  [`5c19f8d6f`](https://github.com/Urigo/graphql-mesh/commit/5c19f8d6f79f2d9bfbeb6458c8dc7a1729c37db9)]:
  - @graphql-mesh/http@0.3.19
  - @graphql-mesh/types@0.91.5
  - @graphql-mesh/config@10.1.6
  - @graphql-mesh/runtime@0.46.14
  - @graphql-mesh/store@0.9.13
  - @graphql-mesh/utils@0.43.13

## 0.82.21

### Patch Changes

- Updated dependencies
  [[`63ab17f0b`](https://github.com/Urigo/graphql-mesh/commit/63ab17f0bd402b5a3923d752ba715f556f3beadd)]:
  - @graphql-mesh/types@0.91.4
  - @graphql-mesh/config@10.1.5
  - @graphql-mesh/http@0.3.18
  - @graphql-mesh/runtime@0.46.13
  - @graphql-mesh/store@0.9.12
  - @graphql-mesh/utils@0.43.12

## 0.82.20

### Patch Changes

- Updated dependencies
  [[`4d61de74e`](https://github.com/Urigo/graphql-mesh/commit/4d61de74ee4bc288eb488c55ae2597b1cb5654a1)]:
  - @graphql-mesh/http@0.3.17

## 0.82.19

### Patch Changes

- Updated dependencies
  [[`1129efbb4`](https://github.com/Urigo/graphql-mesh/commit/1129efbb4cb17ec088d48ebfcc9610823085d025)]:
  - @graphql-mesh/runtime@0.46.12
  - @graphql-mesh/http@0.3.16

## 0.82.18

### Patch Changes

- Updated dependencies
  [[`8c9c39cf5`](https://github.com/Urigo/graphql-mesh/commit/8c9c39cf56c0cd0e3e3908b5c54cb4c1bca4151e),
  [`8c9c39cf5`](https://github.com/Urigo/graphql-mesh/commit/8c9c39cf56c0cd0e3e3908b5c54cb4c1bca4151e),
  [`8c9c39cf5`](https://github.com/Urigo/graphql-mesh/commit/8c9c39cf56c0cd0e3e3908b5c54cb4c1bca4151e),
  [`8c9c39cf5`](https://github.com/Urigo/graphql-mesh/commit/8c9c39cf56c0cd0e3e3908b5c54cb4c1bca4151e)]:
  - @graphql-mesh/config@10.1.4
  - @graphql-mesh/runtime@0.46.11
  - @graphql-mesh/types@0.91.3
  - @graphql-mesh/utils@0.43.11
  - @graphql-mesh/http@0.3.15
  - @graphql-mesh/store@0.9.11

## 0.82.17

### Patch Changes

- [#5130](https://github.com/Urigo/graphql-mesh/pull/5130)
  [`743caf3c8`](https://github.com/Urigo/graphql-mesh/commit/743caf3c8a0f3ebcaae1e4525b2c10b281cdc3aa)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`ws@8.12.1` ↗︎](https://www.npmjs.com/package/ws/v/8.12.1) (from `8.12.0`, in
    `dependencies`)
- Updated dependencies
  [[`975715275`](https://github.com/Urigo/graphql-mesh/commit/9757152751e37062bca4ba114bee65a0c79a3d4d),
  [`989a47802`](https://github.com/Urigo/graphql-mesh/commit/989a478027b703ab969d529f09bc83071fe4f96f),
  [`3f4ca5b6b`](https://github.com/Urigo/graphql-mesh/commit/3f4ca5b6b39b1946fa7bd10f0de2a69b8b414376)]:
  - @graphql-mesh/cross-helpers@0.3.3
  - @graphql-mesh/types@0.91.2
  - @graphql-mesh/runtime@0.46.10
  - @graphql-mesh/config@10.1.3
  - @graphql-mesh/http@0.3.14
  - @graphql-mesh/store@0.9.10
  - @graphql-mesh/utils@0.43.10

## 0.82.16

### Patch Changes

- Updated dependencies
  [[`d694ccc1f`](https://github.com/Urigo/graphql-mesh/commit/d694ccc1f5a2cbc3ed97778a3210594005f2830b)]:
  - @graphql-mesh/utils@0.43.9
  - @graphql-mesh/config@10.1.2
  - @graphql-mesh/http@0.3.13
  - @graphql-mesh/runtime@0.46.9
  - @graphql-mesh/store@0.9.9
  - @graphql-mesh/types@0.91.1

## 0.82.15

### Patch Changes

- [#5091](https://github.com/Urigo/graphql-mesh/pull/5091)
  [`89bb72165`](https://github.com/Urigo/graphql-mesh/commit/89bb7216580a05740a377962ae988a3674b6282e)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@9.2.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/9.2.1)
    (from `9.1.4`, in `dependencies`)
  - Updated dependency [`graphql-ws@5.11.3` ↗︎](https://www.npmjs.com/package/graphql-ws/v/5.11.3)
    (from `5.11.2`, in `dependencies`)

- [#5108](https://github.com/Urigo/graphql-mesh/pull/5108)
  [`de470cf42`](https://github.com/Urigo/graphql-mesh/commit/de470cf42c466d0ca3ca4ef911c4956e9a0d366a)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/core@3.0.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/core/v/3.0.0)
    (from `2.6.8`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typed-document-node@3.0.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typed-document-node/v/3.0.0)
    (from `2.3.12`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript@3.0.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/3.0.0)
    (from `2.8.8`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-operations@3.0.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-operations/v/3.0.0)
    (from `2.5.13`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-resolvers@3.0.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-resolvers/v/3.0.0)
    (from `2.7.13`, in `dependencies`)
- Updated dependencies
  [[`89bb72165`](https://github.com/Urigo/graphql-mesh/commit/89bb7216580a05740a377962ae988a3674b6282e),
  [`89bb72165`](https://github.com/Urigo/graphql-mesh/commit/89bb7216580a05740a377962ae988a3674b6282e),
  [`89bb72165`](https://github.com/Urigo/graphql-mesh/commit/89bb7216580a05740a377962ae988a3674b6282e),
  [`89bb72165`](https://github.com/Urigo/graphql-mesh/commit/89bb7216580a05740a377962ae988a3674b6282e),
  [`89bb72165`](https://github.com/Urigo/graphql-mesh/commit/89bb7216580a05740a377962ae988a3674b6282e),
  [`89bb72165`](https://github.com/Urigo/graphql-mesh/commit/89bb7216580a05740a377962ae988a3674b6282e),
  [`89bb72165`](https://github.com/Urigo/graphql-mesh/commit/89bb7216580a05740a377962ae988a3674b6282e),
  [`7e8bb87dd`](https://github.com/Urigo/graphql-mesh/commit/7e8bb87ddf4cb1210db6873334bdd18007cc0552)]:
  - @graphql-mesh/config@10.1.1
  - @graphql-mesh/cross-helpers@0.3.2
  - @graphql-mesh/http@0.3.12
  - @graphql-mesh/runtime@0.46.8
  - @graphql-mesh/store@0.9.8
  - @graphql-mesh/types@0.91.0
  - @graphql-mesh/utils@0.43.8

## 0.82.14

### Patch Changes

- [#5092](https://github.com/Urigo/graphql-mesh/pull/5092)
  [`a5fbc9562`](https://github.com/Urigo/graphql-mesh/commit/a5fbc95627c156208e7f3891ea871d6c9d4ecfe6)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typescript@2.8.8` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/2.8.8)
    (from `2.8.7`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-operations@2.5.13` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-operations/v/2.5.13)
    (from `2.5.12`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-resolvers@2.7.13` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-resolvers/v/2.7.13)
    (from `2.7.12`, in `dependencies`)

- [#5094](https://github.com/Urigo/graphql-mesh/pull/5094)
  [`a249250a7`](https://github.com/Urigo/graphql-mesh/commit/a249250a77eacb93751d2f17f2f19e3f6f176ee1)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`typescript@4.9.5` ↗︎](https://www.npmjs.com/package/typescript/v/4.9.5)
    (from `4.9.4`, in `dependencies`)
- Updated dependencies
  [[`93692213a`](https://github.com/Urigo/graphql-mesh/commit/93692213a7397110a4ad87cb7d4c752f947f2013),
  [`2005d2b28`](https://github.com/Urigo/graphql-mesh/commit/2005d2b2864b13ae163e86b9ea6627f2a4b2ff72),
  [`2005d2b28`](https://github.com/Urigo/graphql-mesh/commit/2005d2b2864b13ae163e86b9ea6627f2a4b2ff72),
  [`2005d2b28`](https://github.com/Urigo/graphql-mesh/commit/2005d2b2864b13ae163e86b9ea6627f2a4b2ff72),
  [`74124248e`](https://github.com/Urigo/graphql-mesh/commit/74124248ea73e8e75abdd9f02d471eb45e481013),
  [`bcf29dfd0`](https://github.com/Urigo/graphql-mesh/commit/bcf29dfd02d19cf5c770b83fc627f059569a0fac)]:
  - @graphql-mesh/http@0.3.11
  - @graphql-mesh/runtime@0.46.7
  - @graphql-mesh/types@0.90.0
  - @graphql-mesh/utils@0.43.7
  - @graphql-mesh/config@10.1.0
  - @graphql-mesh/store@0.9.7

## 0.82.13

### Patch Changes

- Updated dependencies
  [[`ed5843d8a`](https://github.com/Urigo/graphql-mesh/commit/ed5843d8a771045eed61cdad33b72734666577d5),
  [`ed5843d8a`](https://github.com/Urigo/graphql-mesh/commit/ed5843d8a771045eed61cdad33b72734666577d5),
  [`ed5843d8a`](https://github.com/Urigo/graphql-mesh/commit/ed5843d8a771045eed61cdad33b72734666577d5),
  [`ed5843d8a`](https://github.com/Urigo/graphql-mesh/commit/ed5843d8a771045eed61cdad33b72734666577d5)]:
  - @graphql-mesh/config@10.0.7
  - @graphql-mesh/runtime@0.46.6
  - @graphql-mesh/types@0.89.5
  - @graphql-mesh/utils@0.43.6
  - @graphql-mesh/http@0.3.10
  - @graphql-mesh/store@0.9.6

## 0.82.12

### Patch Changes

- [#5067](https://github.com/Urigo/graphql-mesh/pull/5067)
  [`9d5c92245`](https://github.com/Urigo/graphql-mesh/commit/9d5c92245f6d7ff937ddb950dca38b20f5fabe4c)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`rimraf@4.1.2` ↗︎](https://www.npmjs.com/package/rimraf/v/4.1.2) (from
    `4.1.1`, in `dependencies`)

- [#5061](https://github.com/Urigo/graphql-mesh/pull/5061)
  [`cd389e465`](https://github.com/Urigo/graphql-mesh/commit/cd389e465c12e24cfb443ffb843a03843c4028ec)
  Thanks [@ardatan](https://github.com/ardatan)! - Clarify the error message in case of an invalid
  configuration

- Updated dependencies
  [[`a4ccf07fc`](https://github.com/Urigo/graphql-mesh/commit/a4ccf07fca48813878284d335d7ef8a37a89dacb)]:
  - @graphql-mesh/http@0.3.9

## 0.82.11

### Patch Changes

- [#5049](https://github.com/Urigo/graphql-mesh/pull/5049)
  [`cb7e2c568`](https://github.com/Urigo/graphql-mesh/commit/cb7e2c568dbf027c0023b4a933f5b8f748ac90be)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`mkdirp@2.1.3` ↗︎](https://www.npmjs.com/package/mkdirp/v/2.1.3) (from
    `2.1.1`, in `dependencies`)
  - Updated dependency [`rimraf@4.1.1` ↗︎](https://www.npmjs.com/package/rimraf/v/4.1.1) (from
    `4.1.0`, in `dependencies`)

## 0.82.10

### Patch Changes

- [#4984](https://github.com/Urigo/graphql-mesh/pull/4984)
  [`5c8622ead`](https://github.com/Urigo/graphql-mesh/commit/5c8622ead5588302fa84b0d40e7b25068c17fde1)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`json5@2.2.3` ↗︎](https://www.npmjs.com/package/json5/v/2.2.3) (from `2.2.2`,
    in `dependencies`)

- [#4986](https://github.com/Urigo/graphql-mesh/pull/4986)
  [`0710f10c7`](https://github.com/Urigo/graphql-mesh/commit/0710f10c7197b57403835edb0678eaff6b4daeca)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`tsconfig-paths@4.1.2` ↗︎](https://www.npmjs.com/package/tsconfig-paths/v/4.1.2) (from `4.1.1`,
    in `dependencies`)

- [#4991](https://github.com/Urigo/graphql-mesh/pull/4991)
  [`bb5abc15d`](https://github.com/Urigo/graphql-mesh/commit/bb5abc15d8ff9227f5fc9fafe78d1befc7ae0797)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`ajv@8.12.0` ↗︎](https://www.npmjs.com/package/ajv/v/8.12.0) (from `8.11.2`,
    in `dependencies`)

- [#4996](https://github.com/Urigo/graphql-mesh/pull/4996)
  [`e91e1640c`](https://github.com/Urigo/graphql-mesh/commit/e91e1640ce084a2b3eda4c2f64433c0baf5dda06)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typescript@2.8.7` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/2.8.7)
    (from `2.8.6`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-operations@2.5.12` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-operations/v/2.5.12)
    (from `2.5.11`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-resolvers@2.7.12` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-resolvers/v/2.7.12)
    (from `2.7.11`, in `dependencies`)

- [#4997](https://github.com/Urigo/graphql-mesh/pull/4997)
  [`ffe384441`](https://github.com/Urigo/graphql-mesh/commit/ffe384441539625048b850abb58721cfae885acd)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typed-document-node@2.3.12` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typed-document-node/v/2.3.12)
    (from `2.3.11`, in `dependencies`)

- [#5005](https://github.com/Urigo/graphql-mesh/pull/5005)
  [`07365e684`](https://github.com/Urigo/graphql-mesh/commit/07365e684a52d5a72d3e3dfbd292efb9289a0239)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`ws@8.12.0` ↗︎](https://www.npmjs.com/package/ws/v/8.12.0) (from `8.11.0`, in
    `dependencies`)

- [#5028](https://github.com/Urigo/graphql-mesh/pull/5028)
  [`994813331`](https://github.com/Urigo/graphql-mesh/commit/99481333186e8471207e21ad14c7883f7215ce1c)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@9.1.4` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/9.1.4)
    (from `9.1.3`, in `dependencies`)

- [#5031](https://github.com/Urigo/graphql-mesh/pull/5031)
  [`46d1c8623`](https://github.com/Urigo/graphql-mesh/commit/46d1c86239f7bfe5b0f0e2d50907aa797bf92da5)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`rimraf@4.0.7` ↗︎](https://www.npmjs.com/package/rimraf/v/4.0.7) (from
    `3.0.2`, in `dependencies`)

- [#5042](https://github.com/Urigo/graphql-mesh/pull/5042)
  [`2f0c312df`](https://github.com/Urigo/graphql-mesh/commit/2f0c312dfd4880896d2c084c985bca85130d7bd9)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`mkdirp@2.0.0` ↗︎](https://www.npmjs.com/package/mkdirp/v/2.0.0) (from
    `1.0.4`, in `dependencies`)

- [#5044](https://github.com/Urigo/graphql-mesh/pull/5044)
  [`bc28f678e`](https://github.com/Urigo/graphql-mesh/commit/bc28f678ef3f11fd3270b330150861d3f310ca22)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`mkdirp@2.1.1` ↗︎](https://www.npmjs.com/package/mkdirp/v/2.1.1) (from
    `2.0.0`, in `dependencies`)
  - Updated dependency [`rimraf@4.1.0` ↗︎](https://www.npmjs.com/package/rimraf/v/4.1.0) (from
    `4.0.7`, in `dependencies`)

- [#4930](https://github.com/Urigo/graphql-mesh/pull/4930)
  [`c015b02a1`](https://github.com/Urigo/graphql-mesh/commit/c015b02a1aa50e4d760c3fd59f76dc5dfe587664)
  Thanks [@gilgardosh](https://github.com/gilgardosh)! - Prettier fixes

- [#4971](https://github.com/Urigo/graphql-mesh/pull/4971)
  [`8429bf234`](https://github.com/Urigo/graphql-mesh/commit/8429bf23457aea19969dab246fc4f0517644bf12)
  Thanks [@gilgardosh](https://github.com/gilgardosh)! - Enhance ESM/CJS distinction on artifacts
  generation

- Updated dependencies
  [[`ad938f485`](https://github.com/Urigo/graphql-mesh/commit/ad938f485a9b881a0379284ac582c6c599aa1117),
  [`994813331`](https://github.com/Urigo/graphql-mesh/commit/99481333186e8471207e21ad14c7883f7215ce1c),
  [`994813331`](https://github.com/Urigo/graphql-mesh/commit/99481333186e8471207e21ad14c7883f7215ce1c),
  [`ad938f485`](https://github.com/Urigo/graphql-mesh/commit/ad938f485a9b881a0379284ac582c6c599aa1117),
  [`bb5abc15d`](https://github.com/Urigo/graphql-mesh/commit/bb5abc15d8ff9227f5fc9fafe78d1befc7ae0797),
  [`d573d203f`](https://github.com/Urigo/graphql-mesh/commit/d573d203f8bb04ff75cb4d83ba0deaa2bf9818a7),
  [`d17b6d09d`](https://github.com/Urigo/graphql-mesh/commit/d17b6d09d0f7ddfd529736ea4371f66feafe64ac),
  [`ad938f485`](https://github.com/Urigo/graphql-mesh/commit/ad938f485a9b881a0379284ac582c6c599aa1117),
  [`994813331`](https://github.com/Urigo/graphql-mesh/commit/99481333186e8471207e21ad14c7883f7215ce1c),
  [`994813331`](https://github.com/Urigo/graphql-mesh/commit/99481333186e8471207e21ad14c7883f7215ce1c),
  [`994813331`](https://github.com/Urigo/graphql-mesh/commit/99481333186e8471207e21ad14c7883f7215ce1c),
  [`994813331`](https://github.com/Urigo/graphql-mesh/commit/99481333186e8471207e21ad14c7883f7215ce1c),
  [`c015b02a1`](https://github.com/Urigo/graphql-mesh/commit/c015b02a1aa50e4d760c3fd59f76dc5dfe587664),
  [`4f0b102dd`](https://github.com/Urigo/graphql-mesh/commit/4f0b102ddb093a14c8dec613c3b59db88ba1069e),
  [`d573d203f`](https://github.com/Urigo/graphql-mesh/commit/d573d203f8bb04ff75cb4d83ba0deaa2bf9818a7)]:
  - @graphql-mesh/config@10.0.6
  - @graphql-mesh/cross-helpers@0.3.1
  - @graphql-mesh/http@0.3.8
  - @graphql-mesh/runtime@0.46.5
  - @graphql-mesh/store@0.9.5
  - @graphql-mesh/types@0.89.4
  - @graphql-mesh/utils@0.43.5

## 0.82.9

### Patch Changes

- Updated dependencies
  [[`e701041f3`](https://github.com/Urigo/graphql-mesh/commit/e701041f315e918e74719e2f89e946f56320157e)]:
  - @graphql-mesh/http@0.3.7

## 0.82.8

### Patch Changes

- [#4965](https://github.com/Urigo/graphql-mesh/pull/4965)
  [`06db3cd64`](https://github.com/Urigo/graphql-mesh/commit/06db3cd6479853e536e36cc2619c94dea9c7e5ed)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typed-document-node@2.3.11` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typed-document-node/v/2.3.11)
    (from `2.3.10`, in `dependencies`)

- [#4976](https://github.com/Urigo/graphql-mesh/pull/4976)
  [`f5f5dbb33`](https://github.com/Urigo/graphql-mesh/commit/f5f5dbb33e2b5249b9dff53ca80d12758e7f8ff8)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typescript@2.8.6` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/2.8.6)
    (from `2.8.5`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-operations@2.5.11` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-operations/v/2.5.11)
    (from `2.5.10`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-resolvers@2.7.11` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-resolvers/v/2.7.11)
    (from `2.7.10`, in `dependencies`)
- Updated dependencies
  [[`06db3cd64`](https://github.com/Urigo/graphql-mesh/commit/06db3cd6479853e536e36cc2619c94dea9c7e5ed)]:
  - @graphql-mesh/http@0.3.6

## 0.82.7

### Patch Changes

- [#4975](https://github.com/Urigo/graphql-mesh/pull/4975)
  [`c6aef2bc8`](https://github.com/Urigo/graphql-mesh/commit/c6aef2bc8f69c857d8b71f9afcbb37b110c9fb6d)
  Thanks [@ardatan](https://github.com/ardatan)! - Better process cleanup strategy to prevent
  unexpected errors from WS instance

- Updated dependencies
  [[`292c4fa45`](https://github.com/Urigo/graphql-mesh/commit/292c4fa4520457d4b206872f24d1254173856ecb),
  [`99f4c84e6`](https://github.com/Urigo/graphql-mesh/commit/99f4c84e619996bc4f392bc81c33022b8678e0d9),
  [`99f4c84e6`](https://github.com/Urigo/graphql-mesh/commit/99f4c84e619996bc4f392bc81c33022b8678e0d9),
  [`99f4c84e6`](https://github.com/Urigo/graphql-mesh/commit/99f4c84e619996bc4f392bc81c33022b8678e0d9),
  [`292c4fa45`](https://github.com/Urigo/graphql-mesh/commit/292c4fa4520457d4b206872f24d1254173856ecb)]:
  - @graphql-mesh/http@0.3.5
  - @graphql-mesh/runtime@0.46.4
  - @graphql-mesh/types@0.89.3
  - @graphql-mesh/utils@0.43.4
  - @graphql-mesh/config@10.0.5
  - @graphql-mesh/store@0.9.4

## 0.82.6

### Patch Changes

- [#4952](https://github.com/Urigo/graphql-mesh/pull/4952)
  [`df511ade0`](https://github.com/Urigo/graphql-mesh/commit/df511ade01315bcfe07fd7e482a28128f9df2845)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`json5@2.2.2` ↗︎](https://www.npmjs.com/package/json5/v/2.2.2) (from `2.2.1`,
    in `dependencies`)
- Updated dependencies
  [[`0a4a77135`](https://github.com/Urigo/graphql-mesh/commit/0a4a771353c2fa1700afaeb54561c078df5229ec)]:
  - @graphql-mesh/runtime@0.46.3
  - @graphql-mesh/config@10.0.4
  - @graphql-mesh/http@0.3.4

## 0.82.5

### Patch Changes

- [#4916](https://github.com/Urigo/graphql-mesh/pull/4916)
  [`13e1c1382`](https://github.com/Urigo/graphql-mesh/commit/13e1c1382bcfb31192d903afd8b09421c82a6186)
  Thanks [@ardatan](https://github.com/ardatan)! - Use package reference in bin script

## 0.82.4

### Patch Changes

- [#4914](https://github.com/Urigo/graphql-mesh/pull/4914)
  [`839e2458f`](https://github.com/Urigo/graphql-mesh/commit/839e2458f57fb57105a6b35c9b9a777c53c834f0)
  Thanks [@ardatan](https://github.com/ardatan)! - Avoid '.' imports for ESM support

## 0.82.3

### Patch Changes

- Updated dependencies
  [[`deb9912e0`](https://github.com/Urigo/graphql-mesh/commit/deb9912e0bc2ae782c9570b60a7224b47af341eb)]:
  - @graphql-mesh/types@0.89.2
  - @graphql-mesh/runtime@0.46.2
  - @graphql-mesh/utils@0.43.3
  - @graphql-mesh/config@10.0.3
  - @graphql-mesh/http@0.3.3
  - @graphql-mesh/store@0.9.3

## 0.82.2

### Patch Changes

- [#4906](https://github.com/Urigo/graphql-mesh/pull/4906)
  [`f1c2e20e5`](https://github.com/Urigo/graphql-mesh/commit/f1c2e20e5228425dc220986d85653fc7f3811e43)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/core@2.6.8` ↗︎](https://www.npmjs.com/package/@graphql-codegen/core/v/2.6.8)
    (from `2.6.6`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typed-document-node@2.3.10` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typed-document-node/v/2.3.10)
    (from `2.3.8`, in `dependencies`)

- [#4907](https://github.com/Urigo/graphql-mesh/pull/4907)
  [`ec191126f`](https://github.com/Urigo/graphql-mesh/commit/ec191126f24e041c14a371f17bd37ba1aedec495)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typescript@2.8.5` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/2.8.5)
    (from `2.8.3`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-operations@2.5.10` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-operations/v/2.5.10)
    (from `2.5.8`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-resolvers@2.7.10` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-resolvers/v/2.7.10)
    (from `2.7.8`, in `dependencies`)

- [#4908](https://github.com/Urigo/graphql-mesh/pull/4908)
  [`c51908ecc`](https://github.com/Urigo/graphql-mesh/commit/c51908ecc6420e6d7f5fc2948666fbc35d0e7f4f)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`typescript@4.9.4` ↗︎](https://www.npmjs.com/package/typescript/v/4.9.4)
    (from `4.9.3`, in `dependencies`)
- Updated dependencies
  [[`f1c2e20e5`](https://github.com/Urigo/graphql-mesh/commit/f1c2e20e5228425dc220986d85653fc7f3811e43),
  [`f1c2e20e5`](https://github.com/Urigo/graphql-mesh/commit/f1c2e20e5228425dc220986d85653fc7f3811e43),
  [`f1c2e20e5`](https://github.com/Urigo/graphql-mesh/commit/f1c2e20e5228425dc220986d85653fc7f3811e43)]:
  - @graphql-mesh/runtime@0.46.1
  - @graphql-mesh/types@0.89.1
  - @graphql-mesh/utils@0.43.2
  - @graphql-mesh/config@10.0.2
  - @graphql-mesh/http@0.3.2
  - @graphql-mesh/store@0.9.2

## 0.82.1

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/config@10.0.1

## 0.82.0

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
  - @graphql-mesh/config@10.0.0
  - @graphql-mesh/runtime@0.46.0
  - @graphql-mesh/types@0.89.0
  - @graphql-mesh/http@0.3.1
  - @graphql-mesh/store@0.9.1
  - @graphql-mesh/utils@0.43.1

## 0.81.0

### Minor Changes

- [#4821](https://github.com/Urigo/graphql-mesh/pull/4821)
  [`1a28c92c2`](https://github.com/Urigo/graphql-mesh/commit/1a28c92c2d67b89b48581b7bb1414d1404428cdb)
  Thanks [@ardatan](https://github.com/ardatan)! - Update build flow to fully support both CommonJS
  and ESM

### Patch Changes

- [#4821](https://github.com/Urigo/graphql-mesh/pull/4821)
  [`1a28c92c2`](https://github.com/Urigo/graphql-mesh/commit/1a28c92c2d67b89b48581b7bb1414d1404428cdb)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typescript@2.8.2` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/2.8.2)
    (from `2.8.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-operations@2.5.7` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-operations/v/2.5.7)
    (from `2.5.6`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-resolvers@2.7.7` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-resolvers/v/2.7.7)
    (from `2.7.6`, in `dependencies`)

- [#4874](https://github.com/Urigo/graphql-mesh/pull/4874)
  [`ad07d13c9`](https://github.com/Urigo/graphql-mesh/commit/ad07d13c974f090b59339ed9710b1f1b2b336084)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`tsconfig-paths@4.1.1` ↗︎](https://www.npmjs.com/package/tsconfig-paths/v/4.1.1) (from `4.1.0`,
    in `dependencies`)

- [#4878](https://github.com/Urigo/graphql-mesh/pull/4878)
  [`c047b3088`](https://github.com/Urigo/graphql-mesh/commit/c047b3088e91fec2265dc84ce82d5d45d3429609)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typed-document-node@2.3.8` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typed-document-node/v/2.3.8)
    (from `2.3.7`, in `dependencies`)

- [#4879](https://github.com/Urigo/graphql-mesh/pull/4879)
  [`87ce9338d`](https://github.com/Urigo/graphql-mesh/commit/87ce9338de46314db3840b93bd56388de3c72b54)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typescript@2.8.3` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/2.8.3)
    (from `2.8.2`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-operations@2.5.8` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-operations/v/2.5.8)
    (from `2.5.7`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-resolvers@2.7.8` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-resolvers/v/2.7.8)
    (from `2.7.7`, in `dependencies`)

- [#4901](https://github.com/Urigo/graphql-mesh/pull/4901)
  [`500a4504c`](https://github.com/Urigo/graphql-mesh/commit/500a4504c734ee1eaf55daa2296789096034513f)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@9.1.3` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/9.1.3)
    (from `9.1.1`, in `dependencies`)
- Updated dependencies
  [[`500a4504c`](https://github.com/Urigo/graphql-mesh/commit/500a4504c734ee1eaf55daa2296789096034513f),
  [`500a4504c`](https://github.com/Urigo/graphql-mesh/commit/500a4504c734ee1eaf55daa2296789096034513f),
  [`c047b3088`](https://github.com/Urigo/graphql-mesh/commit/c047b3088e91fec2265dc84ce82d5d45d3429609),
  [`500a4504c`](https://github.com/Urigo/graphql-mesh/commit/500a4504c734ee1eaf55daa2296789096034513f),
  [`500a4504c`](https://github.com/Urigo/graphql-mesh/commit/500a4504c734ee1eaf55daa2296789096034513f),
  [`500a4504c`](https://github.com/Urigo/graphql-mesh/commit/500a4504c734ee1eaf55daa2296789096034513f),
  [`500a4504c`](https://github.com/Urigo/graphql-mesh/commit/500a4504c734ee1eaf55daa2296789096034513f),
  [`1a28c92c2`](https://github.com/Urigo/graphql-mesh/commit/1a28c92c2d67b89b48581b7bb1414d1404428cdb)]:
  - @graphql-mesh/config@9.0.0
  - @graphql-mesh/cross-helpers@0.3.0
  - @graphql-mesh/http@0.3.0
  - @graphql-mesh/runtime@0.45.0
  - @graphql-mesh/store@0.9.0
  - @graphql-mesh/types@0.88.0
  - @graphql-mesh/utils@0.43.0

## 0.80.4

### Patch Changes

- Updated dependencies
  [[`3ced82c45`](https://github.com/Urigo/graphql-mesh/commit/3ced82c45ed50eefe238c569a1eefdac164dff77)]:
  - @graphql-mesh/runtime@0.44.37
  - @graphql-mesh/config@8.0.36
  - @graphql-mesh/http@0.2.20

## 0.80.3

### Patch Changes

- [#4836](https://github.com/Urigo/graphql-mesh/pull/4836)
  [`0f77d4da9`](https://github.com/Urigo/graphql-mesh/commit/0f77d4da986ef7228079afdf4afa1c6838f7cd83)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`cosmiconfig@8.0.0` ↗︎](https://www.npmjs.com/package/cosmiconfig/v/8.0.0)
    (from `7.1.0`, in `dependencies`)

## 0.80.2

### Patch Changes

- Updated dependencies
  [[`eba73c626`](https://github.com/Urigo/graphql-mesh/commit/eba73c6261a2fdde8ece31915202203b70ff0e5f)]:
  - @graphql-mesh/utils@0.42.9
  - @graphql-mesh/config@8.0.35
  - @graphql-mesh/http@0.2.19
  - @graphql-mesh/runtime@0.44.36
  - @graphql-mesh/store@0.8.65
  - @graphql-mesh/types@0.87.1

## 0.80.1

### Patch Changes

- Updated dependencies
  [[`8b25eb578`](https://github.com/Urigo/graphql-mesh/commit/8b25eb578c293ef72de70301f2e24dc0c22ba75b)]:
  - @graphql-mesh/http@0.2.18

## 0.80.0

### Minor Changes

- [`686b3301b`](https://github.com/Urigo/graphql-mesh/commit/686b3301b2441bc095a379d95e77686b4f5ceb70)
  Thanks [@ardatan](https://github.com/ardatan)! - **BREAKING** - Drop `customServerHandler`

### Patch Changes

- [`686b3301b`](https://github.com/Urigo/graphql-mesh/commit/686b3301b2441bc095a379d95e77686b4f5ceb70)
  Thanks [@ardatan](https://github.com/ardatan)! - Fix CF compatibility issues

- Updated dependencies
  [[`0d9771428`](https://github.com/Urigo/graphql-mesh/commit/0d97714284a6eea31c2c9420addd4a1518584924),
  [`686b3301b`](https://github.com/Urigo/graphql-mesh/commit/686b3301b2441bc095a379d95e77686b4f5ceb70),
  [`686b3301b`](https://github.com/Urigo/graphql-mesh/commit/686b3301b2441bc095a379d95e77686b4f5ceb70)]:
  - @graphql-mesh/config@8.0.34
  - @graphql-mesh/types@0.87.0
  - @graphql-mesh/http@0.2.17
  - @graphql-mesh/runtime@0.44.35
  - @graphql-mesh/store@0.8.64
  - @graphql-mesh/utils@0.42.8

## 0.79.7

### Patch Changes

- Updated dependencies
  [[`7df7c644d`](https://github.com/Urigo/graphql-mesh/commit/7df7c644d85c00c0c0c3f8907854bbef50d298eb),
  [`968bb382e`](https://github.com/Urigo/graphql-mesh/commit/968bb382e40674adb85e7a3a53e94683dd070aae),
  [`7df7c644d`](https://github.com/Urigo/graphql-mesh/commit/7df7c644d85c00c0c0c3f8907854bbef50d298eb),
  [`7df7c644d`](https://github.com/Urigo/graphql-mesh/commit/7df7c644d85c00c0c0c3f8907854bbef50d298eb)]:
  - @graphql-mesh/config@8.0.33
  - @graphql-mesh/http@0.2.16
  - @graphql-mesh/runtime@0.44.34

## 0.79.6

### Patch Changes

- Updated dependencies
  [[`ef6cc3b25`](https://github.com/Urigo/graphql-mesh/commit/ef6cc3b2565b8efd0c6c0dfbc8040747b8d80573),
  [`b0adaa48c`](https://github.com/Urigo/graphql-mesh/commit/b0adaa48cf9f389ead587a23decd4750a74d8f55)]:
  - @graphql-mesh/http@0.2.15

## 0.79.5

### Patch Changes

- Updated dependencies
  [[`3d8f23adb`](https://github.com/Urigo/graphql-mesh/commit/3d8f23adb28ca102b19433eca5baf8d341ac7305)]:
  - @graphql-mesh/runtime@0.44.33
  - @graphql-mesh/http@0.2.14

## 0.79.4

### Patch Changes

- [#4790](https://github.com/Urigo/graphql-mesh/pull/4790)
  [`8c7d96cff`](https://github.com/Urigo/graphql-mesh/commit/8c7d96cff868095216520bafebe989ec94a9df65)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@9.1.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/9.1.0)
    (from `9.0.1`, in `dependencies`)

- [#4807](https://github.com/Urigo/graphql-mesh/pull/4807)
  [`65c2a85b7`](https://github.com/Urigo/graphql-mesh/commit/65c2a85b7a564840f455ac2afe39505706e46e62)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`cosmiconfig@7.1.0` ↗︎](https://www.npmjs.com/package/cosmiconfig/v/7.1.0)
    (from `7.0.1`, in `dependencies`)

- [#4809](https://github.com/Urigo/graphql-mesh/pull/4809)
  [`db95881b5`](https://github.com/Urigo/graphql-mesh/commit/db95881b530053064425f476ccac7d552d44af33)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`ajv@8.11.2` ↗︎](https://www.npmjs.com/package/ajv/v/8.11.2) (from `8.11.0`,
    in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/core@2.6.6` ↗︎](https://www.npmjs.com/package/@graphql-codegen/core/v/2.6.6)
    (from `2.6.5`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typed-document-node@2.3.7` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typed-document-node/v/2.3.7)
    (from `2.3.6`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@9.1.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/9.1.1)
    (from `9.1.0`, in `dependencies`)

- [#4813](https://github.com/Urigo/graphql-mesh/pull/4813)
  [`9cbcd1baa`](https://github.com/Urigo/graphql-mesh/commit/9cbcd1baa3725a78b0c82b5d12df7afb7ddd9631)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typescript@2.8.2` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/2.8.2)
    (from `2.8.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-operations@2.5.7` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-operations/v/2.5.7)
    (from `2.5.6`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-resolvers@2.7.7` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-resolvers/v/2.7.7)
    (from `2.7.6`, in `dependencies`)

- [#4814](https://github.com/Urigo/graphql-mesh/pull/4814)
  [`7390ca341`](https://github.com/Urigo/graphql-mesh/commit/7390ca341c9135625f89f1e03a9d15938880154e)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typescript@2.8.2` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/2.8.2)
    (from `2.8.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-operations@2.5.7` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-operations/v/2.5.7)
    (from `2.5.6`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-resolvers@2.7.7` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-resolvers/v/2.7.7)
    (from `2.7.6`, in `dependencies`)
  - Updated dependency [`typescript@4.9.3` ↗︎](https://www.npmjs.com/package/typescript/v/4.9.3)
    (from `4.8.4`, in `dependencies`)
- Updated dependencies
  [[`8c7d96cff`](https://github.com/Urigo/graphql-mesh/commit/8c7d96cff868095216520bafebe989ec94a9df65),
  [`db95881b5`](https://github.com/Urigo/graphql-mesh/commit/db95881b530053064425f476ccac7d552d44af33),
  [`8c7d96cff`](https://github.com/Urigo/graphql-mesh/commit/8c7d96cff868095216520bafebe989ec94a9df65),
  [`db95881b5`](https://github.com/Urigo/graphql-mesh/commit/db95881b530053064425f476ccac7d552d44af33),
  [`990f649ef`](https://github.com/Urigo/graphql-mesh/commit/990f649ef8832bc786b89b0c15744d49a422bb03),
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
  - @graphql-mesh/config@8.0.32
  - @graphql-mesh/cross-helpers@0.2.10
  - @graphql-mesh/http@0.2.13
  - @graphql-mesh/runtime@0.44.32
  - @graphql-mesh/store@0.8.63
  - @graphql-mesh/types@0.86.0
  - @graphql-mesh/utils@0.42.7

## 0.79.3

### Patch Changes

- [#4773](https://github.com/Urigo/graphql-mesh/pull/4773)
  [`d9c5c1195`](https://github.com/Urigo/graphql-mesh/commit/d9c5c119522a1c4cad455d62818e07a2b8f41005)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/core@2.6.4` ↗︎](https://www.npmjs.com/package/@graphql-codegen/core/v/2.6.4)
    (from `2.6.2`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typed-document-node@2.3.6` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typed-document-node/v/2.3.6)
    (from `2.3.5`, in `dependencies`)

- [#4774](https://github.com/Urigo/graphql-mesh/pull/4774)
  [`2e3d12328`](https://github.com/Urigo/graphql-mesh/commit/2e3d12328302f2412cff2ce1df492dbaa590c78c)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typescript@2.8.1` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/2.8.1)
    (from `2.8.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-generic-sdk@3.0.4` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-generic-sdk/v/3.0.4)
    (from `3.0.3`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-operations@2.5.6` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-operations/v/2.5.6)
    (from `2.5.5`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-resolvers@2.7.6` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-resolvers/v/2.7.6)
    (from `2.7.5`, in `dependencies`)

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
    [`@graphql-codegen/core@2.6.5` ↗︎](https://www.npmjs.com/package/@graphql-codegen/core/v/2.6.5)
    (from `2.6.4`, in `dependencies`)
  - Updated dependency [`yargs@17.6.1` ↗︎](https://www.npmjs.com/package/yargs/v/17.6.1) (from
    `17.6.0`, in `dependencies`)

- [#4782](https://github.com/Urigo/graphql-mesh/pull/4782)
  [`13cc0f98a`](https://github.com/Urigo/graphql-mesh/commit/13cc0f98a96d162feca005eabf847027c08377fc)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`yargs@17.6.2` ↗︎](https://www.npmjs.com/package/yargs/v/17.6.2) (from
    `17.6.1`, in `dependencies`)

- [#4788](https://github.com/Urigo/graphql-mesh/pull/4788)
  [`e3e68ec9b`](https://github.com/Urigo/graphql-mesh/commit/e3e68ec9b2af2dc8e94c5a5e8b067112a6cdde64)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`ws@8.11.0` ↗︎](https://www.npmjs.com/package/ws/v/8.11.0) (from `8.10.0`, in
    `dependencies`)
- Updated dependencies
  [[`d9c5c1195`](https://github.com/Urigo/graphql-mesh/commit/d9c5c119522a1c4cad455d62818e07a2b8f41005),
  [`a764fe0d3`](https://github.com/Urigo/graphql-mesh/commit/a764fe0d36928cd830e79942f8ab57cd70d2602a),
  [`85e5071d0`](https://github.com/Urigo/graphql-mesh/commit/85e5071d084d5372830213511f55f4a30a17bb33),
  [`a764fe0d3`](https://github.com/Urigo/graphql-mesh/commit/a764fe0d36928cd830e79942f8ab57cd70d2602a),
  [`d9c5c1195`](https://github.com/Urigo/graphql-mesh/commit/d9c5c119522a1c4cad455d62818e07a2b8f41005),
  [`8e94f36a7`](https://github.com/Urigo/graphql-mesh/commit/8e94f36a77a1e666144c6a8797e0049ab64062d9),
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
  [`081b3e957`](https://github.com/Urigo/graphql-mesh/commit/081b3e9579d6e6f56c05d7b3837c03d9896b665b),
  [`9a56eb45b`](https://github.com/Urigo/graphql-mesh/commit/9a56eb45bcbaa1eb58d9d7537b5d08ca4fef658f)]:
  - @graphql-mesh/config@8.0.31
  - @graphql-mesh/cross-helpers@0.2.9
  - @graphql-mesh/http@0.2.12
  - @graphql-mesh/runtime@0.44.31
  - @graphql-mesh/store@0.8.62
  - @graphql-mesh/types@0.85.7
  - @graphql-mesh/utils@0.42.6

## 0.79.2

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
  [`f26714af8`](https://github.com/Urigo/graphql-mesh/commit/f26714af8afff2eb5384f7294f5d8856eb5cf20a)]:
  - @graphql-mesh/config@8.0.30
  - @graphql-mesh/cross-helpers@0.2.8
  - @graphql-mesh/runtime@0.44.30
  - @graphql-mesh/store@0.8.61
  - @graphql-mesh/types@0.85.6
  - @graphql-mesh/utils@0.42.5
  - @graphql-mesh/http@0.2.11

## 0.79.1

### Patch Changes

- Updated dependencies
  [[`d5f2d950e`](https://github.com/Urigo/graphql-mesh/commit/d5f2d950e6318a74c062c9dbc436d5e9c0e8d59d)]:
  - @graphql-mesh/utils@0.42.4
  - @graphql-mesh/config@8.0.29
  - @graphql-mesh/http@0.2.10
  - @graphql-mesh/runtime@0.44.29
  - @graphql-mesh/store@0.8.60
  - @graphql-mesh/types@0.85.5

## 0.79.0

### Minor Changes

- [`9690163ff`](https://github.com/Urigo/graphql-mesh/commit/9690163ff2ee0ef52fe0887c507846bb70b6bfc9)
  Thanks [@ardatan](https://github.com/ardatan)! - Now you can enable Node clusters with FORK env
  var

### Patch Changes

- [#4745](https://github.com/Urigo/graphql-mesh/pull/4745)
  [`bfedc23d9`](https://github.com/Urigo/graphql-mesh/commit/bfedc23d978089d15d9b67320fde0e6f5ac762fd)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@8.13.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.13.0)
    (from `8.12.0`, in `dependencies`)
- Updated dependencies
  [[`bfedc23d9`](https://github.com/Urigo/graphql-mesh/commit/bfedc23d978089d15d9b67320fde0e6f5ac762fd),
  [`305dd2262`](https://github.com/Urigo/graphql-mesh/commit/305dd2262054f4173384c0af8f90e8879411bbe0),
  [`bfedc23d9`](https://github.com/Urigo/graphql-mesh/commit/bfedc23d978089d15d9b67320fde0e6f5ac762fd),
  [`305dd2262`](https://github.com/Urigo/graphql-mesh/commit/305dd2262054f4173384c0af8f90e8879411bbe0),
  [`bfedc23d9`](https://github.com/Urigo/graphql-mesh/commit/bfedc23d978089d15d9b67320fde0e6f5ac762fd),
  [`305dd2262`](https://github.com/Urigo/graphql-mesh/commit/305dd2262054f4173384c0af8f90e8879411bbe0),
  [`bfedc23d9`](https://github.com/Urigo/graphql-mesh/commit/bfedc23d978089d15d9b67320fde0e6f5ac762fd),
  [`bfedc23d9`](https://github.com/Urigo/graphql-mesh/commit/bfedc23d978089d15d9b67320fde0e6f5ac762fd),
  [`bfedc23d9`](https://github.com/Urigo/graphql-mesh/commit/bfedc23d978089d15d9b67320fde0e6f5ac762fd)]:
  - @graphql-mesh/config@8.0.28
  - @graphql-mesh/cross-helpers@0.2.7
  - @graphql-mesh/http@0.2.9
  - @graphql-mesh/runtime@0.44.28
  - @graphql-mesh/store@0.8.59
  - @graphql-mesh/types@0.85.4
  - @graphql-mesh/utils@0.42.3

## 0.78.41

### Patch Changes

- [#4732](https://github.com/Urigo/graphql-mesh/pull/4732)
  [`704a0bd6e`](https://github.com/Urigo/graphql-mesh/commit/704a0bd6e904b4f46a24f8844834adb3bd501e56)
  Thanks [@gilgardosh](https://github.com/gilgardosh)! - dependencies updates:
  - Updated dependency
    [`@graphql-mesh/config@8.0.26` ↗︎](https://www.npmjs.com/package/@graphql-mesh/config/v/8.0.26)
    (from `8.0.25`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/runtime@0.44.26` ↗︎](https://www.npmjs.com/package/@graphql-mesh/runtime/v/0.44.26)
    (from `0.44.25`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/utils@0.42.1` ↗︎](https://www.npmjs.com/package/@graphql-mesh/utils/v/0.42.1)
    (from `0.42.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/store@0.8.57` ↗︎](https://www.npmjs.com/package/@graphql-mesh/store/v/0.8.57)
    (from `0.8.56`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/types@0.85.2` ↗︎](https://www.npmjs.com/package/@graphql-mesh/types/v/0.85.2)
    (from `0.85.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/http@0.2.7` ↗︎](https://www.npmjs.com/package/@graphql-mesh/http/v/0.2.7) (from
    `0.2.6`, in `dependencies`)
- Updated dependencies
  [[`704a0bd6e`](https://github.com/Urigo/graphql-mesh/commit/704a0bd6e904b4f46a24f8844834adb3bd501e56),
  [`704a0bd6e`](https://github.com/Urigo/graphql-mesh/commit/704a0bd6e904b4f46a24f8844834adb3bd501e56),
  [`704a0bd6e`](https://github.com/Urigo/graphql-mesh/commit/704a0bd6e904b4f46a24f8844834adb3bd501e56),
  [`704a0bd6e`](https://github.com/Urigo/graphql-mesh/commit/704a0bd6e904b4f46a24f8844834adb3bd501e56),
  [`704a0bd6e`](https://github.com/Urigo/graphql-mesh/commit/704a0bd6e904b4f46a24f8844834adb3bd501e56),
  [`704a0bd6e`](https://github.com/Urigo/graphql-mesh/commit/704a0bd6e904b4f46a24f8844834adb3bd501e56)]:
  - @graphql-mesh/config@8.0.27
  - @graphql-mesh/http@0.2.8
  - @graphql-mesh/runtime@0.44.27
  - @graphql-mesh/store@0.8.58
  - @graphql-mesh/types@0.85.3
  - @graphql-mesh/utils@0.42.2

## 0.78.40

### Patch Changes

- [#4728](https://github.com/Urigo/graphql-mesh/pull/4728)
  [`c72d904dc`](https://github.com/Urigo/graphql-mesh/commit/c72d904dc11adfd3b6ee1695b1aaeae6ab64e1e9)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typescript@2.8.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/2.8.0)
    (from `2.7.5`, in `dependencies`)
  - Updated dependency [`ws@8.10.0` ↗︎](https://www.npmjs.com/package/ws/v/8.10.0) (from `8.9.0`, in
    `dependencies`)

- [#4729](https://github.com/Urigo/graphql-mesh/pull/4729)
  [`6086e29f5`](https://github.com/Urigo/graphql-mesh/commit/6086e29f588310197b41a9b1b03ec5f1a7f1b419)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typescript@2.8.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/2.8.0)
    (from `2.7.5`, in `dependencies`)
- Updated dependencies
  [[`c72d904dc`](https://github.com/Urigo/graphql-mesh/commit/c72d904dc11adfd3b6ee1695b1aaeae6ab64e1e9),
  [`c72d904dc`](https://github.com/Urigo/graphql-mesh/commit/c72d904dc11adfd3b6ee1695b1aaeae6ab64e1e9),
  [`c72d904dc`](https://github.com/Urigo/graphql-mesh/commit/c72d904dc11adfd3b6ee1695b1aaeae6ab64e1e9),
  [`09c286994`](https://github.com/Urigo/graphql-mesh/commit/09c28699441cda92f79e4e9b8464e7be5f46a786)]:
  - @graphql-mesh/config@8.0.26
  - @graphql-mesh/http@0.2.7
  - @graphql-mesh/runtime@0.44.26
  - @graphql-mesh/types@0.85.2
  - @graphql-mesh/utils@0.42.1
  - @graphql-mesh/store@0.8.57

## 0.78.39

### Patch Changes

- Updated dependencies
  [[`52b9c79d4`](https://github.com/Urigo/graphql-mesh/commit/52b9c79d4d1e665c81623a3fbe48706afe82e645)]:
  - @graphql-mesh/runtime@0.44.25
  - @graphql-mesh/http@0.2.6

## 0.78.38

### Patch Changes

- [#4714](https://github.com/Urigo/graphql-mesh/pull/4714)
  [`b0cf29072`](https://github.com/Urigo/graphql-mesh/commit/b0cf290721e83a47f127d6c64f669bc7668532c7)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typed-document-node@2.3.5` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typed-document-node/v/2.3.5)
    (from `2.3.4`, in `dependencies`)

- [#4715](https://github.com/Urigo/graphql-mesh/pull/4715)
  [`112e89638`](https://github.com/Urigo/graphql-mesh/commit/112e89638b91771275822449e96d318867ceecfc)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typescript@2.7.5` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/2.7.5)
    (from `2.7.4`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-generic-sdk@3.0.3` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-generic-sdk/v/3.0.3)
    (from `3.0.2`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-operations@2.5.5` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-operations/v/2.5.5)
    (from `2.5.4`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-resolvers@2.7.5` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-resolvers/v/2.7.5)
    (from `2.7.4`, in `dependencies`)

- [`41ac14ca5`](https://github.com/Urigo/graphql-mesh/commit/41ac14ca5e2d9e9e44c21b40978f29764f7c1c95)
  Thanks [@ardatan](https://github.com/ardatan)! - fix(cli): prevent duplicate schema generation on
  mesh start

- Updated dependencies
  [[`e4eb7a71d`](https://github.com/Urigo/graphql-mesh/commit/e4eb7a71db5b7ef350d8ac101a1125424d4a26cb)]:
  - @graphql-mesh/http@0.2.5
  - @graphql-mesh/config@8.0.25

## 0.78.37

### Patch Changes

- Updated dependencies
  [[`49765b2c3`](https://github.com/Urigo/graphql-mesh/commit/49765b2c321a5fcb1511ac57f56701dc17fae835)]:
  - @graphql-mesh/http@0.2.4

## 0.78.36

### Patch Changes

- Updated dependencies
  [[`398af2bf6`](https://github.com/Urigo/graphql-mesh/commit/398af2bf602182ca315bc8d99d2237ad1a16ee48),
  [`1d61fbcec`](https://github.com/Urigo/graphql-mesh/commit/1d61fbcecb8d5b286bb1c2e727bdf7d233c566da)]:
  - @graphql-mesh/runtime@0.44.24
  - @graphql-mesh/types@0.85.1
  - @graphql-mesh/utils@0.42.0
  - @graphql-mesh/http@0.2.3
  - @graphql-mesh/config@8.0.24
  - @graphql-mesh/store@0.8.56

## 0.78.35

### Patch Changes

- Updated dependencies
  [[`2365f8986`](https://github.com/Urigo/graphql-mesh/commit/2365f8986b69754482d71a5b414b697a9ff86b98),
  [`c82a1c158`](https://github.com/Urigo/graphql-mesh/commit/c82a1c15873f59837a670186590d0723e5574d11)]:
  - @graphql-mesh/http@0.2.2
  - @graphql-mesh/runtime@0.44.23
  - @graphql-mesh/config@8.0.23

## 0.78.34

### Patch Changes

- [#4666](https://github.com/Urigo/graphql-mesh/pull/4666)
  [`46da24706`](https://github.com/Urigo/graphql-mesh/commit/46da24706aaf720695ce5099232537e1e44bab09)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typed-document-node@2.3.4` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typed-document-node/v/2.3.4)
    (from `2.3.3`, in `dependencies`)

- [#4667](https://github.com/Urigo/graphql-mesh/pull/4667)
  [`3fc049d40`](https://github.com/Urigo/graphql-mesh/commit/3fc049d40adb80c27dab73e9eb92cf03abbabed1)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typescript@2.7.4` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/2.7.4)
    (from `2.7.3`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-generic-sdk@3.0.2` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-generic-sdk/v/3.0.2)
    (from `3.0.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-operations@2.5.4` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-operations/v/2.5.4)
    (from `2.5.3`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-resolvers@2.7.4` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-resolvers/v/2.7.4)
    (from `2.7.3`, in `dependencies`)

- [#4632](https://github.com/Urigo/graphql-mesh/pull/4632)
  [`52c7b0949`](https://github.com/Urigo/graphql-mesh/commit/52c7b09493316e9b3843e93ee6cdea41b94dd9de)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - Replace `0.0.0.0` with `localhost` while
  opening in browser

- Updated dependencies
  [[`299770a78`](https://github.com/Urigo/graphql-mesh/commit/299770a781211badd594e2f3c88bf1e66736b170),
  [`2b619b732`](https://github.com/Urigo/graphql-mesh/commit/2b619b732d35355855b4a4175a0c3050f14d9fda),
  [`2b619b732`](https://github.com/Urigo/graphql-mesh/commit/2b619b732d35355855b4a4175a0c3050f14d9fda),
  [`299770a78`](https://github.com/Urigo/graphql-mesh/commit/299770a781211badd594e2f3c88bf1e66736b170),
  [`db9005a50`](https://github.com/Urigo/graphql-mesh/commit/db9005a50d9e2f4b60fc5345e387646f4feb1bf2),
  [`2b619b732`](https://github.com/Urigo/graphql-mesh/commit/2b619b732d35355855b4a4175a0c3050f14d9fda),
  [`858135646`](https://github.com/Urigo/graphql-mesh/commit/8581356462ae06b2acff96330aabf458f21e7a63),
  [`858135646`](https://github.com/Urigo/graphql-mesh/commit/8581356462ae06b2acff96330aabf458f21e7a63)]:
  - @graphql-mesh/config@8.0.22
  - @graphql-mesh/http@0.2.1
  - @graphql-mesh/runtime@0.44.22

## 0.78.33

### Patch Changes

- Updated dependencies
  [[`80eefaaa8`](https://github.com/Urigo/graphql-mesh/commit/80eefaaa831cddf0e52519378ce3a2d36793f6a8),
  [`6fb57d3ba`](https://github.com/Urigo/graphql-mesh/commit/6fb57d3ba6ce68e47d9f5dbf54e57d178441fa18),
  [`814f2d516`](https://github.com/Urigo/graphql-mesh/commit/814f2d51692df593fcf368765e9c8a0ce99f46bd)]:
  - @graphql-mesh/http@0.2.0
  - @graphql-mesh/types@0.85.0
  - @graphql-mesh/config@8.0.21
  - @graphql-mesh/runtime@0.44.21
  - @graphql-mesh/store@0.8.55
  - @graphql-mesh/utils@0.41.22

## 0.78.32

### Patch Changes

- Updated dependencies
  [[`2be940966`](https://github.com/Urigo/graphql-mesh/commit/2be940966d820d8cee2ab50aec6283df95d7b607),
  [`637e9e9d8`](https://github.com/Urigo/graphql-mesh/commit/637e9e9d8a702cf28cde48137a0f73bab7628f6d)]:
  - @graphql-mesh/http@0.1.28
  - @graphql-mesh/types@0.84.10
  - @graphql-mesh/config@8.0.20
  - @graphql-mesh/runtime@0.44.20
  - @graphql-mesh/store@0.8.54
  - @graphql-mesh/utils@0.41.21

## 0.78.31

### Patch Changes

- Updated dependencies
  [[`bb54ecc1a`](https://github.com/Urigo/graphql-mesh/commit/bb54ecc1a5e69584bd4c41bf26484afcd70e7bc5)]:
  - @graphql-mesh/config@8.0.19

## 0.78.30

### Patch Changes

- Updated dependencies
  [[`dd831a7d1`](https://github.com/Urigo/graphql-mesh/commit/dd831a7d1256400d1b7441cfb99b517cf856ce5b)]:
  - @graphql-mesh/types@0.84.9
  - @graphql-mesh/config@8.0.18
  - @graphql-mesh/http@0.1.27
  - @graphql-mesh/runtime@0.44.19
  - @graphql-mesh/store@0.8.53
  - @graphql-mesh/utils@0.41.20

## 0.78.29

### Patch Changes

- Updated dependencies
  [[`5b44abcd2`](https://github.com/Urigo/graphql-mesh/commit/5b44abcd2aaa765ee329539112d9dface063efa6)]:
  - @graphql-mesh/utils@0.41.19
  - @graphql-mesh/config@8.0.17
  - @graphql-mesh/http@0.1.26
  - @graphql-mesh/runtime@0.44.18
  - @graphql-mesh/store@0.8.52
  - @graphql-mesh/types@0.84.8

## 0.78.28

### Patch Changes

- Updated dependencies
  [[`70b3f55a5`](https://github.com/Urigo/graphql-mesh/commit/70b3f55a5e8a8b033397015fb82daebcb1c4af6d)]:
  - @graphql-mesh/runtime@0.44.17
  - @graphql-mesh/http@0.1.25

## 0.78.27

### Patch Changes

- [#4602](https://github.com/Urigo/graphql-mesh/pull/4602)
  [`a2a60ac0c`](https://github.com/Urigo/graphql-mesh/commit/a2a60ac0ce4065a0e048417891c900c605b7184f)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`dotenv@16.0.3` ↗︎](https://www.npmjs.com/package/dotenv/v/16.0.3) (from
    `16.0.2`, in `dependencies`)

- [#4612](https://github.com/Urigo/graphql-mesh/pull/4612)
  [`217739cb5`](https://github.com/Urigo/graphql-mesh/commit/217739cb5f7d9c0a451f8981d20aa2ccad5bb9f2)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`yargs@17.6.0` ↗︎](https://www.npmjs.com/package/yargs/v/17.6.0) (from
    `17.5.1`, in `dependencies`)
- Updated dependencies
  [[`f7a811038`](https://github.com/Urigo/graphql-mesh/commit/f7a811038d4ca38d9518280a4402ab561bd96ec1),
  [`ffb301435`](https://github.com/Urigo/graphql-mesh/commit/ffb3014353c17d23a03cf8001eba606c85c2043f),
  [`ffb301435`](https://github.com/Urigo/graphql-mesh/commit/ffb3014353c17d23a03cf8001eba606c85c2043f),
  [`ffb301435`](https://github.com/Urigo/graphql-mesh/commit/ffb3014353c17d23a03cf8001eba606c85c2043f)]:
  - @graphql-mesh/http@0.1.24
  - @graphql-mesh/runtime@0.44.16
  - @graphql-mesh/types@0.84.7
  - @graphql-mesh/utils@0.41.18
  - @graphql-mesh/config@8.0.16
  - @graphql-mesh/store@0.8.51

## 0.78.26

### Patch Changes

- Updated dependencies
  [[`31a64714a`](https://github.com/Urigo/graphql-mesh/commit/31a64714a3e47dc41b950b3e1cfd1a49e7ff2d8a),
  [`31a64714a`](https://github.com/Urigo/graphql-mesh/commit/31a64714a3e47dc41b950b3e1cfd1a49e7ff2d8a),
  [`31a64714a`](https://github.com/Urigo/graphql-mesh/commit/31a64714a3e47dc41b950b3e1cfd1a49e7ff2d8a),
  [`31a64714a`](https://github.com/Urigo/graphql-mesh/commit/31a64714a3e47dc41b950b3e1cfd1a49e7ff2d8a)]:
  - @graphql-mesh/runtime@0.44.15
  - @graphql-mesh/types@0.84.6
  - @graphql-mesh/utils@0.41.17
  - @graphql-mesh/config@8.0.15
  - @graphql-mesh/http@0.1.23
  - @graphql-mesh/store@0.8.50

## 0.78.25

### Patch Changes

- [#4571](https://github.com/Urigo/graphql-mesh/pull/4571)
  [`1a8e80870`](https://github.com/Urigo/graphql-mesh/commit/1a8e8087039646b7ccf02d76cbed134854271516)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency [`ws@8.9.0` ↗︎](https://www.npmjs.com/package/ws/v/8.9.0) (from `8.8.1`, in
    `dependencies`)

- [#4573](https://github.com/Urigo/graphql-mesh/pull/4573)
  [`6df0993b7`](https://github.com/Urigo/graphql-mesh/commit/6df0993b777e1fe7ed0f4bb500e48aa2672ca0ea)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`ws@8.9.0` ↗︎](https://www.npmjs.com/package/ws/v/8.9.0) (from `8.8.1`, in
    `dependencies`)

- [#4592](https://github.com/Urigo/graphql-mesh/pull/4592)
  [`463462742`](https://github.com/Urigo/graphql-mesh/commit/463462742421497a119157811404845900e259d4)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`typescript@4.8.4` ↗︎](https://www.npmjs.com/package/typescript/v/4.8.4)
    (from `4.8.3`, in `dependencies`)
- Updated dependencies
  [[`1a8e80870`](https://github.com/Urigo/graphql-mesh/commit/1a8e8087039646b7ccf02d76cbed134854271516),
  [`6df0993b7`](https://github.com/Urigo/graphql-mesh/commit/6df0993b777e1fe7ed0f4bb500e48aa2672ca0ea),
  [`88ab8f9ae`](https://github.com/Urigo/graphql-mesh/commit/88ab8f9ae32a4d0f52c978d625082abe075bebe4),
  [`88ab8f9ae`](https://github.com/Urigo/graphql-mesh/commit/88ab8f9ae32a4d0f52c978d625082abe075bebe4),
  [`45d1a6ef3`](https://github.com/Urigo/graphql-mesh/commit/45d1a6ef3a9b492fec05e3a97ee1bdac47c96528),
  [`1a8e80870`](https://github.com/Urigo/graphql-mesh/commit/1a8e8087039646b7ccf02d76cbed134854271516)]:
  - @graphql-mesh/http@0.1.22
  - @graphql-mesh/utils@0.41.16
  - @graphql-mesh/runtime@0.44.14
  - @graphql-mesh/config@8.0.14
  - @graphql-mesh/store@0.8.49
  - @graphql-mesh/types@0.84.5

## 0.78.24

### Patch Changes

- [#4563](https://github.com/Urigo/graphql-mesh/pull/4563)
  [`186e37bcd`](https://github.com/Urigo/graphql-mesh/commit/186e37bcd94c6eae16b30abd2f4c8b04d2ef422e)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`graphql-ws@5.11.2` ↗︎](https://www.npmjs.com/package/graphql-ws/v/5.11.2)
    (from `5.11.1`, in `dependencies`)

- Updated dependencies
  [[`186e37bcd`](https://github.com/Urigo/graphql-mesh/commit/186e37bcd94c6eae16b30abd2f4c8b04d2ef422e)]:
  - @graphql-mesh/utils@0.41.15
  - @graphql-mesh/config@8.0.13
  - @graphql-mesh/http@0.1.21
  - @graphql-mesh/runtime@0.44.13
  - @graphql-mesh/store@0.8.48
  - @graphql-mesh/types@0.84.4

## 0.78.23

### Patch Changes

- Updated dependencies
  [[`d08ed0e77`](https://github.com/Urigo/graphql-mesh/commit/d08ed0e77a274ceaccff6c7a2b2c80326ca5d035),
  [`93f4ed55d`](https://github.com/Urigo/graphql-mesh/commit/93f4ed55de7b9f2a55e11bf1df4ab7b4c59b3825)]:
  - @graphql-mesh/http@0.1.20
  - @graphql-mesh/utils@0.41.14
  - @graphql-mesh/config@8.0.12
  - @graphql-mesh/runtime@0.44.12
  - @graphql-mesh/store@0.8.47
  - @graphql-mesh/types@0.84.3

## 0.78.22

### Patch Changes

- [`37eae3e00`](https://github.com/Urigo/graphql-mesh/commit/37eae3e000c70cb8381529ff4068a634d29ac160)
  Thanks [@ardatan](https://github.com/ardatan)! - Fix implicit typings issue with
  `createBuiltMeshHTTPHandler`

- Updated dependencies
  [[`37eae3e00`](https://github.com/Urigo/graphql-mesh/commit/37eae3e000c70cb8381529ff4068a634d29ac160)]:
  - @graphql-mesh/http@0.1.19

## 0.78.21

### Patch Changes

- Updated dependencies
  [[`e038c27f2`](https://github.com/Urigo/graphql-mesh/commit/e038c27f28f7439e8f90edf7a53f6abc1ffc11e2)]:
  - @graphql-mesh/http@0.1.18

## 0.78.20

### Patch Changes

- Updated dependencies
  [[`ff251e4c7`](https://github.com/Urigo/graphql-mesh/commit/ff251e4c7654306d3030774447c991788768e148)]:
  - @graphql-mesh/types@0.84.2
  - @graphql-mesh/config@8.0.11
  - @graphql-mesh/http@0.1.17
  - @graphql-mesh/runtime@0.44.11
  - @graphql-mesh/store@0.8.46
  - @graphql-mesh/utils@0.41.13

## 0.78.19

### Patch Changes

- Updated dependencies
  [[`b444a9c1c`](https://github.com/Urigo/graphql-mesh/commit/b444a9c1c5a48962f76e111b9121124847ea9db6)]:
  - @graphql-mesh/store@0.8.45
  - @graphql-mesh/config@8.0.10
  - @graphql-mesh/types@0.84.1
  - @graphql-mesh/http@0.1.16
  - @graphql-mesh/runtime@0.44.10
  - @graphql-mesh/utils@0.41.12

## 0.78.18

### Patch Changes

- Updated dependencies
  [[`f72520b17`](https://github.com/Urigo/graphql-mesh/commit/f72520b175f7a52bff6db8b342f357df857dde09)]:
  - @graphql-mesh/http@0.1.15

## 0.78.17

### Patch Changes

- [#4509](https://github.com/Urigo/graphql-mesh/pull/4509)
  [`7254e96a5`](https://github.com/Urigo/graphql-mesh/commit/7254e96a51758353c450b0fbac2ebfd0455274be)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`graphql-ws@5.11.1` ↗︎](https://www.npmjs.com/package/graphql-ws/v/5.11.1)
    (from `5.10.2`, in `dependencies`)
  - Removed dependency
    [`graphql-yoga@3.0.0-alpha-20220905163021-e923bb34` ↗︎](https://www.npmjs.com/package/graphql-yoga/v/3.0.0-alpha-20220905163021-e923bb34)
    (from `dependencies`)

- Updated dependencies
  [[`7254e96a5`](https://github.com/Urigo/graphql-mesh/commit/7254e96a51758353c450b0fbac2ebfd0455274be)]:
  - @graphql-mesh/http@0.1.14

## 0.78.16

### Patch Changes

- [#4502](https://github.com/Urigo/graphql-mesh/pull/4502)
  [`82f4b24fb`](https://github.com/Urigo/graphql-mesh/commit/82f4b24fbd64fb9bf0deb8990c153666a71f42aa)
  Thanks [@ardatan](https://github.com/ardatan)! - Fix TS issues on artifacts

- Updated dependencies
  [[`82f4b24fb`](https://github.com/Urigo/graphql-mesh/commit/82f4b24fbd64fb9bf0deb8990c153666a71f42aa),
  [`82f4b24fb`](https://github.com/Urigo/graphql-mesh/commit/82f4b24fbd64fb9bf0deb8990c153666a71f42aa)]:
  - @graphql-mesh/http@0.1.13
  - @graphql-mesh/config@8.0.9

## 0.78.15

### Patch Changes

- Updated dependencies
  [[`077e65c18`](https://github.com/Urigo/graphql-mesh/commit/077e65c1857aaefa2689f33decc9e72ded281c94),
  [`ee1cb6f76`](https://github.com/Urigo/graphql-mesh/commit/ee1cb6f7620f71fd824e69f4171cfef6c5d51794),
  [`5fcdc1791`](https://github.com/Urigo/graphql-mesh/commit/5fcdc1791fa7b5945ce76fd3653e99c63ad9b32b)]:
  - @graphql-mesh/types@0.84.0
  - @graphql-mesh/http@0.1.12
  - @graphql-mesh/config@8.0.8
  - @graphql-mesh/runtime@0.44.9
  - @graphql-mesh/store@0.8.44
  - @graphql-mesh/utils@0.41.11

## 0.78.14

### Patch Changes

- Updated dependencies
  [[`cb6fa8c82`](https://github.com/Urigo/graphql-mesh/commit/cb6fa8c82640c72768290a7843a8b767a57e09d7)]:
  - @graphql-mesh/runtime@0.44.8
  - @graphql-mesh/http@0.1.11

## 0.78.13

### Patch Changes

- Updated dependencies
  [[`15230bc53`](https://github.com/Urigo/graphql-mesh/commit/15230bc534e4f5e769b6f1210120472c98d842b5)]:
  - @graphql-mesh/runtime@0.44.7
  - @graphql-mesh/config@8.0.7
  - @graphql-mesh/http@0.1.10

## 0.78.12

### Patch Changes

- [#4487](https://github.com/Urigo/graphql-mesh/pull/4487)
  [`39f440e36`](https://github.com/Urigo/graphql-mesh/commit/39f440e36018f98a41a37b5465ea6617c5fc6c7e)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Removed dependency
    [`graphql-scalars@1.18.0` ↗︎](https://www.npmjs.com/package/graphql-scalars/v/1.18.0) (from
    `dependencies`)

- [#4487](https://github.com/Urigo/graphql-mesh/pull/4487)
  [`39f440e36`](https://github.com/Urigo/graphql-mesh/commit/39f440e36018f98a41a37b5465ea6617c5fc6c7e)
  Thanks [@ardatan](https://github.com/ardatan)! - - Do not assume scalars' types by using
  graphql-scalars
  - Create unified executor only once at startup
  - Respect predefined type definitions for scalars in the source types
    `.mesh/sources/SOURCE_NAME/types.ts` like `BigInt: bigint`
  - Respect introspection fields correctly
- Updated dependencies
  [[`39f440e36`](https://github.com/Urigo/graphql-mesh/commit/39f440e36018f98a41a37b5465ea6617c5fc6c7e)]:
  - @graphql-mesh/runtime@0.44.6
  - @graphql-mesh/config@8.0.6
  - @graphql-mesh/http@0.1.9

## 0.78.11

### Patch Changes

- [#4481](https://github.com/Urigo/graphql-mesh/pull/4481)
  [`add1020c9`](https://github.com/Urigo/graphql-mesh/commit/add1020c903fc47850054165968ee602fe2b3cc5)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`graphql-ws@5.10.2` ↗︎](https://www.npmjs.com/package/graphql-ws/v/5.10.2)
    (from `5.10.1`, in `dependencies`)

- Updated dependencies
  [[`add1020c9`](https://github.com/Urigo/graphql-mesh/commit/add1020c903fc47850054165968ee602fe2b3cc5)]:
  - @graphql-mesh/store@0.8.43
  - @graphql-mesh/config@8.0.5
  - @graphql-mesh/types@0.83.5
  - @graphql-mesh/runtime@0.44.5
  - @graphql-mesh/utils@0.41.10
  - @graphql-mesh/http@0.1.8

## 0.78.10

### Patch Changes

- [`f95e19b8f`](https://github.com/Urigo/graphql-mesh/commit/f95e19b8f240a3326380c04f2cf73eeaebc523b1)
  Thanks [@ardatan](https://github.com/ardatan)! - Fix createBuiltMeshHTTPHandler params

## 0.78.9

### Patch Changes

- [#4439](https://github.com/Urigo/graphql-mesh/pull/4439)
  [`78599180d`](https://github.com/Urigo/graphql-mesh/commit/78599180d76f71e6d23114a0115e6338785a44d2)
  Thanks [@gilgardosh](https://github.com/gilgardosh)! - dependencies updates:
  - Updated dependency
    [`@graphql-mesh/config@8.0.3` ↗︎](https://www.npmjs.com/package/@graphql-mesh/config/v/8.0.3)
    (from `7.1.2`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/cross-helpers@0.2.5` ↗︎](https://www.npmjs.com/package/@graphql-mesh/cross-helpers/v/0.2.5)
    (from `0.2.3`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/runtime@0.44.3` ↗︎](https://www.npmjs.com/package/@graphql-mesh/runtime/v/0.44.3)
    (from `0.43.2`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/utils@0.41.8` ↗︎](https://www.npmjs.com/package/@graphql-mesh/utils/v/0.41.8)
    (from `0.41.2`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/store@0.8.41` ↗︎](https://www.npmjs.com/package/@graphql-mesh/store/v/0.8.41)
    (from `0.8.35`, in `dependencies`)
  - Updated dependency
    [`@graphql-mesh/types@0.83.3` ↗︎](https://www.npmjs.com/package/@graphql-mesh/types/v/0.83.3)
    (from `0.82.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@8.12.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.12.0)
    (from `8.10.1`, in `dependencies`)
  - Updated dependency [`typescript@4.8.3` ↗︎](https://www.npmjs.com/package/typescript/v/4.8.3)
    (from `4.8.2`, in `dependencies`)
  - Added dependency
    [`@graphql-mesh/http@0.1.6` ↗︎](https://www.npmjs.com/package/@graphql-mesh/http/v/0.1.6) (to
    `dependencies`)
  - Added dependency
    [`graphql-yoga@3.0.0-alpha-20220905163021-e923bb34` ↗︎](https://www.npmjs.com/package/graphql-yoga/v/3.0.0-alpha-20220905163021-e923bb34)
    (to `dependencies`)
  - Added dependency
    [`graphql-scalars@1.18.0` ↗︎](https://www.npmjs.com/package/graphql-scalars/v/1.18.0) (to
    `dependencies`)
  - Removed dependency
    [`@graphql-tools/code-file-loader@7.3.4` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.4)
    (from `dependencies`)
  - Removed dependency
    [`@graphql-tools/load@7.7.5` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.7.5) (from
    `dependencies`)
  - Removed dependency
    [`@graphql-tools/graphql-file-loader@7.5.3` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/7.5.3)
    (from `dependencies`)
  - Removed dependency
    [`@graphql-tools/wrap@9.0.5` ↗︎](https://www.npmjs.com/package/@graphql-tools/wrap/v/9.0.5) (from
    `dependencies`)
  - Removed dependency
    [`@graphql-yoga/node@^2.4.0` ↗︎](https://www.npmjs.com/package/@graphql-yoga/node/v/null) (from
    `dependencies`)
  - Removed dependency
    [`cookie-parser@1.4.6` ↗︎](https://www.npmjs.com/package/cookie-parser/v/1.4.6) (from
    `dependencies`)
  - Removed dependency [`cors@2.8.5` ↗︎](https://www.npmjs.com/package/cors/v/2.8.5) (from
    `dependencies`)
  - Removed dependency [`express@4.18.1` ↗︎](https://www.npmjs.com/package/express/v/4.18.1) (from
    `dependencies`)

- Updated dependencies
  [[`78599180d`](https://github.com/Urigo/graphql-mesh/commit/78599180d76f71e6d23114a0115e6338785a44d2),
  [`78599180d`](https://github.com/Urigo/graphql-mesh/commit/78599180d76f71e6d23114a0115e6338785a44d2),
  [`78599180d`](https://github.com/Urigo/graphql-mesh/commit/78599180d76f71e6d23114a0115e6338785a44d2),
  [`78599180d`](https://github.com/Urigo/graphql-mesh/commit/78599180d76f71e6d23114a0115e6338785a44d2),
  [`78599180d`](https://github.com/Urigo/graphql-mesh/commit/78599180d76f71e6d23114a0115e6338785a44d2),
  [`78599180d`](https://github.com/Urigo/graphql-mesh/commit/78599180d76f71e6d23114a0115e6338785a44d2),
  [`317f6b454`](https://github.com/Urigo/graphql-mesh/commit/317f6b454db59e351cf6360df5575248cb579dd4)]:
  - @graphql-mesh/config@8.0.4
  - @graphql-mesh/cross-helpers@0.2.6
  - @graphql-mesh/runtime@0.44.4
  - @graphql-mesh/store@0.8.42
  - @graphql-mesh/types@0.83.4
  - @graphql-mesh/utils@0.41.9
  - @graphql-mesh/http@0.1.7

## 0.78.8

### Patch Changes

- Updated dependencies
  [[`e7f2fd8dd`](https://github.com/Urigo/graphql-mesh/commit/e7f2fd8dde7bac82ffaf6a5021797e7850227cc4)]:
  - @graphql-mesh/http@0.1.6

## 0.78.7

### Patch Changes

- [`497cb187c`](https://github.com/Urigo/graphql-mesh/commit/497cb187c08540d31570ca618a70195518e5d9ae)
  Thanks [@ardatan](https://github.com/ardatan)! - Cleanup unused dependencies

## 0.78.6

### Patch Changes

- [#4466](https://github.com/Urigo/graphql-mesh/pull/4466)
  [`6f52af1c2`](https://github.com/Urigo/graphql-mesh/commit/6f52af1c2d6bf0a9de555a4d535b459ff2d8987f)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/code-file-loader@7.3.6` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.6)
    (from `7.3.5`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@8.12.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.12.0)
    (from `8.11.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@7.7.7` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.7.7) (from
    `7.7.6`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@7.5.5` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/7.5.5)
    (from `7.5.4`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/wrap@9.2.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/wrap/v/9.2.0) (from
    `9.0.6`, in `dependencies`)

- Updated dependencies
  [[`6f52af1c2`](https://github.com/Urigo/graphql-mesh/commit/6f52af1c2d6bf0a9de555a4d535b459ff2d8987f),
  [`6f52af1c2`](https://github.com/Urigo/graphql-mesh/commit/6f52af1c2d6bf0a9de555a4d535b459ff2d8987f),
  [`6f52af1c2`](https://github.com/Urigo/graphql-mesh/commit/6f52af1c2d6bf0a9de555a4d535b459ff2d8987f),
  [`6f52af1c2`](https://github.com/Urigo/graphql-mesh/commit/6f52af1c2d6bf0a9de555a4d535b459ff2d8987f),
  [`6f52af1c2`](https://github.com/Urigo/graphql-mesh/commit/6f52af1c2d6bf0a9de555a4d535b459ff2d8987f),
  [`6f52af1c2`](https://github.com/Urigo/graphql-mesh/commit/6f52af1c2d6bf0a9de555a4d535b459ff2d8987f)]:
  - @graphql-mesh/config@8.0.3
  - @graphql-mesh/cross-helpers@0.2.5
  - @graphql-mesh/runtime@0.44.3
  - @graphql-mesh/store@0.8.41
  - @graphql-mesh/types@0.83.3
  - @graphql-mesh/utils@0.41.8
  - @graphql-mesh/http@0.1.5

## 0.78.5

### Patch Changes

- [`35366d0b5`](https://github.com/Urigo/graphql-mesh/commit/35366d0b585a7d25d75f493648b6a679a876ec2a)
  Thanks [@ardatan](https://github.com/ardatan)! - Fix
  `Cannot read properties of undefined (reading 'codegenScalarType')`

## 0.78.4

### Patch Changes

- Updated dependencies
  [[`d84f81d94`](https://github.com/Urigo/graphql-mesh/commit/d84f81d9487ce228125863b8b283adab75daff19),
  [`d84f81d94`](https://github.com/Urigo/graphql-mesh/commit/d84f81d9487ce228125863b8b283adab75daff19)]:
  - @graphql-mesh/runtime@0.44.2
  - @graphql-mesh/utils@0.41.7
  - @graphql-mesh/http@0.1.4
  - @graphql-mesh/config@8.0.2
  - @graphql-mesh/store@0.8.40
  - @graphql-mesh/types@0.83.2

## 0.78.3

### Patch Changes

- [#4453](https://github.com/Urigo/graphql-mesh/pull/4453)
  [`2a3753b5a`](https://github.com/Urigo/graphql-mesh/commit/2a3753b5a4bd23c7c89f4f08a3e55093e24902a8)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@whatwg-node/server@0.2.0` ↗︎](https://www.npmjs.com/package/@whatwg-node/server/v/0.2.0) (from
    `0.1.2`, in `dependencies`)
  - Updated dependency
    [`@whatwg-node/fetch@0.4.2` ↗︎](https://www.npmjs.com/package/@whatwg-node/fetch/v/0.4.2) (from
    `0.3.2`, in `dependencies`)

- [#4459](https://github.com/Urigo/graphql-mesh/pull/4459)
  [`bbc60df14`](https://github.com/Urigo/graphql-mesh/commit/bbc60df149b9866cd5e9860b8b4d7197d132fcb3)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`typescript@4.8.3` ↗︎](https://www.npmjs.com/package/typescript/v/4.8.3)
    (from `4.8.2`, in `dependencies`)

- Updated dependencies
  [[`2a3753b5a`](https://github.com/Urigo/graphql-mesh/commit/2a3753b5a4bd23c7c89f4f08a3e55093e24902a8),
  [`2a3753b5a`](https://github.com/Urigo/graphql-mesh/commit/2a3753b5a4bd23c7c89f4f08a3e55093e24902a8),
  [`2a3753b5a`](https://github.com/Urigo/graphql-mesh/commit/2a3753b5a4bd23c7c89f4f08a3e55093e24902a8),
  [`2a3753b5a`](https://github.com/Urigo/graphql-mesh/commit/2a3753b5a4bd23c7c89f4f08a3e55093e24902a8)]:
  - @graphql-mesh/config@8.0.1
  - @graphql-mesh/http@0.1.3
  - @graphql-mesh/runtime@0.44.1
  - @graphql-mesh/utils@0.41.6
  - @graphql-mesh/store@0.8.39
  - @graphql-mesh/types@0.83.1

## 0.78.2

### Patch Changes

- [#4451](https://github.com/Urigo/graphql-mesh/pull/4451)
  [`a56ebcec5`](https://github.com/Urigo/graphql-mesh/commit/a56ebcec503402fbdb3d4e3561fd2e38e4dd5c43)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Added dependency
    [`graphql-scalars@1.18.0` ↗︎](https://www.npmjs.com/package/graphql-scalars/v/1.18.0) (to
    `dependencies`)

- [#4451](https://github.com/Urigo/graphql-mesh/pull/4451)
  [`a56ebcec5`](https://github.com/Urigo/graphql-mesh/commit/a56ebcec503402fbdb3d4e3561fd2e38e4dd5c43)
  Thanks [@ardatan](https://github.com/ardatan)! - Fix TypeScript typings for additional scalars;

  For example;
  - `BigInt` should be `bigint`
  - `PositiveInt` should be `int`
  - `File` should be `File`
  - `NonEmptyString` should be `string`
  - `DateTime` should be `Date`

- Updated dependencies
  [[`a56ebcec5`](https://github.com/Urigo/graphql-mesh/commit/a56ebcec503402fbdb3d4e3561fd2e38e4dd5c43),
  [`24afabece`](https://github.com/Urigo/graphql-mesh/commit/24afabece51aee171f902776d3f59b4a17026c49),
  [`44b868196`](https://github.com/Urigo/graphql-mesh/commit/44b86819695a298e60b1d7b6c54ae2772e8f1588)]:
  - @graphql-mesh/types@0.83.0
  - @graphql-mesh/runtime@0.44.0
  - @graphql-mesh/config@8.0.0
  - @graphql-mesh/store@0.8.38
  - @graphql-mesh/utils@0.41.5
  - @graphql-mesh/http@0.1.2

## 0.78.1

### Patch Changes

- [#4443](https://github.com/Urigo/graphql-mesh/pull/4443)
  [`9dac0d835`](https://github.com/Urigo/graphql-mesh/commit/9dac0d8355148d86d75bceb4c4983960e8063c53)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/code-file-loader@7.3.5` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.5)
    (from `7.3.4`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@8.11.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.11.0)
    (from `8.10.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@7.7.6` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.7.6) (from
    `7.7.5`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@7.5.4` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/7.5.4)
    (from `7.5.3`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/wrap@9.0.6` ↗︎](https://www.npmjs.com/package/@graphql-tools/wrap/v/9.0.6) (from
    `9.0.5`, in `dependencies`)

- Updated dependencies
  [[`9dac0d835`](https://github.com/Urigo/graphql-mesh/commit/9dac0d8355148d86d75bceb4c4983960e8063c53),
  [`9dac0d835`](https://github.com/Urigo/graphql-mesh/commit/9dac0d8355148d86d75bceb4c4983960e8063c53),
  [`9dac0d835`](https://github.com/Urigo/graphql-mesh/commit/9dac0d8355148d86d75bceb4c4983960e8063c53),
  [`9dac0d835`](https://github.com/Urigo/graphql-mesh/commit/9dac0d8355148d86d75bceb4c4983960e8063c53),
  [`9dac0d835`](https://github.com/Urigo/graphql-mesh/commit/9dac0d8355148d86d75bceb4c4983960e8063c53),
  [`9dac0d835`](https://github.com/Urigo/graphql-mesh/commit/9dac0d8355148d86d75bceb4c4983960e8063c53)]:
  - @graphql-mesh/config@7.1.4
  - @graphql-mesh/cross-helpers@0.2.4
  - @graphql-mesh/runtime@0.43.4
  - @graphql-mesh/store@0.8.37
  - @graphql-mesh/types@0.82.3
  - @graphql-mesh/utils@0.41.4
  - @graphql-mesh/http@0.1.1

## 0.78.0

### Minor Changes

- [#4440](https://github.com/Urigo/graphql-mesh/pull/4440)
  [`b9bb80094`](https://github.com/Urigo/graphql-mesh/commit/b9bb8009407d27440267a5e9a7ec5dbfecc9bf8f)
  Thanks [@ardatan](https://github.com/ardatan)! - - Drop express and other Node specific server
  packages
  - Introduce a new platform agnostic HTTP handler package using itty-router and @whatwg-node/server
  - Introduce a new function in the artifacts that allows you to create a platform agnostic HTTP
    handler;

  For example in CF Workers

  ```ts
  import { createBuiltMeshHTTPHandler } from '../.mesh'

  self.addEventListener('fetch', createBuiltMeshHTTPHandler())
  ```

### Patch Changes

- [#4440](https://github.com/Urigo/graphql-mesh/pull/4440)
  [`b9bb80094`](https://github.com/Urigo/graphql-mesh/commit/b9bb8009407d27440267a5e9a7ec5dbfecc9bf8f)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Added dependency
    [`@graphql-mesh/http@0.0.0` ↗︎](https://www.npmjs.com/package/@graphql-mesh/http/v/0.0.0) (to
    `dependencies`)
  - Added dependency
    [`@whatwg-node/server@0.1.2` ↗︎](https://www.npmjs.com/package/@whatwg-node/server/v/0.1.2) (to
    `dependencies`)
  - Added dependency
    [`@whatwg-node/fetch@0.3.2` ↗︎](https://www.npmjs.com/package/@whatwg-node/fetch/v/0.3.2) (to
    `dependencies`)
  - Added dependency
    [`graphql-yoga@3.0.0-alpha-20220905163021-e923bb34` ↗︎](https://www.npmjs.com/package/graphql-yoga/v/3.0.0-alpha-20220905163021-e923bb34)
    (to `dependencies`)
  - Added dependency [`itty-router@2.6.1` ↗︎](https://www.npmjs.com/package/itty-router/v/2.6.1) (to
    `dependencies`)
  - Added dependency
    [`itty-router-extras@0.4.2` ↗︎](https://www.npmjs.com/package/itty-router-extras/v/0.4.2) (to
    `dependencies`)
  - Removed dependency
    [`@graphql-yoga/node@^2.4.0` ↗︎](https://www.npmjs.com/package/@graphql-yoga/node/v/null) (from
    `dependencies`)
  - Removed dependency
    [`cookie-parser@1.4.6` ↗︎](https://www.npmjs.com/package/cookie-parser/v/1.4.6) (from
    `dependencies`)
  - Removed dependency [`cors@2.8.5` ↗︎](https://www.npmjs.com/package/cors/v/2.8.5) (from
    `dependencies`)
  - Removed dependency [`express@4.18.1` ↗︎](https://www.npmjs.com/package/express/v/4.18.1) (from
    `dependencies`)

- Updated dependencies
  [[`b9bb80094`](https://github.com/Urigo/graphql-mesh/commit/b9bb8009407d27440267a5e9a7ec5dbfecc9bf8f),
  [`b9bb80094`](https://github.com/Urigo/graphql-mesh/commit/b9bb8009407d27440267a5e9a7ec5dbfecc9bf8f)]:
  - @graphql-mesh/http@0.1.0
  - @graphql-mesh/types@0.82.2
  - @graphql-mesh/config@7.1.3
  - @graphql-mesh/runtime@0.43.3
  - @graphql-mesh/store@0.8.36
  - @graphql-mesh/utils@0.41.3

## 0.77.3

### Patch Changes

- [#4434](https://github.com/Urigo/graphql-mesh/pull/4434)
  [`14c2c4830`](https://github.com/Urigo/graphql-mesh/commit/14c2c4830aa1994dadf4ae4a425e97aedb27fb76)
  Thanks [@ardatan](https://github.com/ardatan)! - Deduplicate imports in the artifacts to prevent
  `Identifier 'X' has already been declared.` error

- Updated dependencies
  [[`14c2c4830`](https://github.com/Urigo/graphql-mesh/commit/14c2c4830aa1994dadf4ae4a425e97aedb27fb76)]:
  - @graphql-mesh/config@7.1.2

## 0.77.2

### Patch Changes

- [#4418](https://github.com/Urigo/graphql-mesh/pull/4418)
  [`59dbb1985`](https://github.com/Urigo/graphql-mesh/commit/59dbb1985b07a250f0113d70e0f55e467dc17812)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`dotenv@16.0.2` ↗︎](https://www.npmjs.com/package/dotenv/v/16.0.2) (from
    `16.0.1`, in `dependencies`)

- Updated dependencies
  [[`59dbb1985`](https://github.com/Urigo/graphql-mesh/commit/59dbb1985b07a250f0113d70e0f55e467dc17812),
  [`59dbb1985`](https://github.com/Urigo/graphql-mesh/commit/59dbb1985b07a250f0113d70e0f55e467dc17812),
  [`3165827f7`](https://github.com/Urigo/graphql-mesh/commit/3165827f74b48a914b9604b024cd1318c211aa14)]:
  - @graphql-mesh/config@7.1.1
  - @graphql-mesh/runtime@0.43.2
  - @graphql-mesh/types@0.82.1
  - @graphql-mesh/store@0.8.35
  - @graphql-mesh/utils@0.41.2

## 0.77.1

### Patch Changes

- Updated dependencies
  [[`ca7994fad`](https://github.com/Urigo/graphql-mesh/commit/ca7994fad35d8d88e66117cb166e329ccda09bf9),
  [`ca7994fad`](https://github.com/Urigo/graphql-mesh/commit/ca7994fad35d8d88e66117cb166e329ccda09bf9)]:
  - @graphql-mesh/types@0.82.0
  - @graphql-mesh/config@7.1.0
  - @graphql-mesh/runtime@0.43.1
  - @graphql-mesh/store@0.8.34
  - @graphql-mesh/utils@0.41.1

## 0.77.0

### Minor Changes

- [#4396](https://github.com/Urigo/graphql-mesh/pull/4396)
  [`df37c40f4`](https://github.com/Urigo/graphql-mesh/commit/df37c40f47c6c53949f5d5f71e062c09fe5e1bd0)
  Thanks [@ardatan](https://github.com/ardatan)! - Drop webhook plugin and automatically handle
  webhooks. See the documentation for more information

- [`3d8d45685`](https://github.com/Urigo/graphql-mesh/commit/3d8d45685741ca132104de7c8a37ac92b407c2f9)
  Thanks [@ardatan](https://github.com/ardatan)! - Now types of each source are located in their own
  directory inside the artifacts

### Patch Changes

- [#4380](https://github.com/Urigo/graphql-mesh/pull/4380)
  [`e69462cac`](https://github.com/Urigo/graphql-mesh/commit/e69462cac667c4ffb2d9ba35adeef15264d263fd)
  Thanks [@gilgardosh](https://github.com/gilgardosh)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/code-file-loader@7.3.4` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.4)
    (from `7.3.3`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@8.10.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.10.1)
    (from `8.10.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@7.7.5` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.7.5) (from
    `7.7.4`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@7.5.3` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/7.5.3)
    (from `7.5.2`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/wrap@9.0.5` ↗︎](https://www.npmjs.com/package/@graphql-tools/wrap/v/9.0.5) (from
    `9.0.4`, in `dependencies`)

- [#4384](https://github.com/Urigo/graphql-mesh/pull/4384)
  [`5351278f0`](https://github.com/Urigo/graphql-mesh/commit/5351278f0073b27d339c1bbcad410e9520638709)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`typescript@4.8.2` ↗︎](https://www.npmjs.com/package/typescript/v/4.8.2)
    (from `4.7.4`, in `dependencies`)

- [#4389](https://github.com/Urigo/graphql-mesh/pull/4389)
  [`12ae4469a`](https://github.com/Urigo/graphql-mesh/commit/12ae4469aa89d613bfd36a87579adc1ae62c4a1f)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/code-file-loader@7.3.4` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.4)
    (from `7.3.3`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@8.10.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.10.1)
    (from `8.10.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@7.7.5` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.7.5) (from
    `7.7.4`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@7.5.3` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/7.5.3)
    (from `7.5.2`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/wrap@9.0.5` ↗︎](https://www.npmjs.com/package/@graphql-tools/wrap/v/9.0.5) (from
    `9.0.4`, in `dependencies`)

- Updated dependencies
  [[`e69462cac`](https://github.com/Urigo/graphql-mesh/commit/e69462cac667c4ffb2d9ba35adeef15264d263fd),
  [`12ae4469a`](https://github.com/Urigo/graphql-mesh/commit/12ae4469aa89d613bfd36a87579adc1ae62c4a1f),
  [`d87907736`](https://github.com/Urigo/graphql-mesh/commit/d87907736588520628acb32d9a83e3d39dba7b2f),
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
  [`3d8d45685`](https://github.com/Urigo/graphql-mesh/commit/3d8d45685741ca132104de7c8a37ac92b407c2f9),
  [`d87907736`](https://github.com/Urigo/graphql-mesh/commit/d87907736588520628acb32d9a83e3d39dba7b2f),
  [`7a4023a2c`](https://github.com/Urigo/graphql-mesh/commit/7a4023a2cac2dacc8e78e10dabee65427b9a5e54),
  [`15f315959`](https://github.com/Urigo/graphql-mesh/commit/15f315959f4eb70327e3df4c97fa081b75021f5f)]:
  - @graphql-mesh/config@7.0.0
  - @graphql-mesh/cross-helpers@0.2.3
  - @graphql-mesh/runtime@0.43.0
  - @graphql-mesh/store@0.8.33
  - @graphql-mesh/types@0.81.0
  - @graphql-mesh/utils@0.41.0

## 0.76.2

### Patch Changes

- Updated dependencies
  [[`b5c59ffce`](https://github.com/Urigo/graphql-mesh/commit/b5c59ffceae7091f8d2b98ee548890acdbd57824),
  [`b5c59ffce`](https://github.com/Urigo/graphql-mesh/commit/b5c59ffceae7091f8d2b98ee548890acdbd57824),
  [`b5c59ffce`](https://github.com/Urigo/graphql-mesh/commit/b5c59ffceae7091f8d2b98ee548890acdbd57824),
  [`be79b20a5`](https://github.com/Urigo/graphql-mesh/commit/be79b20a59b14d5d79bfeb260e4ecabc58c26efb),
  [`b5c59ffce`](https://github.com/Urigo/graphql-mesh/commit/b5c59ffceae7091f8d2b98ee548890acdbd57824)]:
  - @graphql-mesh/config@6.2.0
  - @graphql-mesh/runtime@0.42.3
  - @graphql-mesh/utils@0.40.0
  - @graphql-mesh/types@0.80.2
  - @graphql-mesh/store@0.8.32

## 0.76.1

### Patch Changes

- [`1fbadb454`](https://github.com/Urigo/graphql-mesh/commit/1fbadb454b21411dabcb4771c2747c2ec49133c9)
  Thanks [@ardatan](https://github.com/ardatan)! - Do not print duplicate error messages if the
  schema generation fails

## 0.76.0

### Minor Changes

- [#4353](https://github.com/Urigo/graphql-mesh/pull/4353)
  [`f23e14eba`](https://github.com/Urigo/graphql-mesh/commit/f23e14ebaf7c6a869207edc43b0e2a8114d0d21f)
  Thanks [@ardatan](https://github.com/ardatan)! - Now CLI reports critical errors with stack traces
  even if DEBUG isn't enabled, and error messages are no longer trimmed.

  ```diff
  Schema couldn't be generated because of the following errors:
  - - Foo bar is n...
  + - Foo bar is not valid
  + at /somepath/somejsfile.js:123:2
  + at /someotherpath/someotherjs.file:232:4
  ```

* [#4353](https://github.com/Urigo/graphql-mesh/pull/4353)
  [`f23e14eba`](https://github.com/Urigo/graphql-mesh/commit/f23e14ebaf7c6a869207edc43b0e2a8114d0d21f)
  Thanks [@ardatan](https://github.com/ardatan)! - New flag for `mesh build`. You can set
  `mesh build --throwOnInvalidConfig=true` to make the CLI throw an exception if the configuration
  file is invalid per Mesh's configuration schema

### Patch Changes

- Updated dependencies
  [[`f23e14eba`](https://github.com/Urigo/graphql-mesh/commit/f23e14ebaf7c6a869207edc43b0e2a8114d0d21f),
  [`f23e14eba`](https://github.com/Urigo/graphql-mesh/commit/f23e14ebaf7c6a869207edc43b0e2a8114d0d21f)]:
  - @graphql-mesh/utils@0.39.0
  - @graphql-mesh/config@6.1.0
  - @graphql-mesh/runtime@0.42.2
  - @graphql-mesh/store@0.8.31
  - @graphql-mesh/types@0.80.1

## 0.75.12

### Patch Changes

- [#4336](https://github.com/Urigo/graphql-mesh/pull/4336)
  [`130d7bdeb`](https://github.com/Urigo/graphql-mesh/commit/130d7bdeb190ebf8fa2d6c7565289891e824bb40)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/typescript-generic-sdk@3.0.1` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-generic-sdk/v/3.0.1)
    (from `3.0.0`, in `dependencies`)
  - Updated dependency [`graphql-ws@5.10.1` ↗︎](https://www.npmjs.com/package/graphql-ws/v/5.10.1)
    (from `5.10.0`, in `dependencies`)

* [`e81f3e9a1`](https://github.com/Urigo/graphql-mesh/commit/e81f3e9a1729b0e6ffeaf433d29d122e6c0173e5)
  Thanks [@ardatan](https://github.com/ardatan)! - fix(cli): enable document validation while
  running codegen with the generated schema and provided documents

* Updated dependencies
  [[`de7081cdb`](https://github.com/Urigo/graphql-mesh/commit/de7081cdbb4c6ddb8ff60ac15089a19f70ee3a3a),
  [`fd9356d31`](https://github.com/Urigo/graphql-mesh/commit/fd9356d31ace0bc411602a31e419a9091b6c3323),
  [`f882aca38`](https://github.com/Urigo/graphql-mesh/commit/f882aca388380ad9dff1d618424e8a36b8607319)]:
  - @graphql-mesh/config@6.0.1
  - @graphql-mesh/runtime@0.42.1
  - @graphql-mesh/types@0.80.0
  - @graphql-mesh/store@0.8.30
  - @graphql-mesh/utils@0.38.1

## 0.75.11

### Patch Changes

- Updated dependencies
  [[`209717f0b`](https://github.com/Urigo/graphql-mesh/commit/209717f0b87a56326cfd37fb9f26cb1ccbc47b1a),
  [`209717f0b`](https://github.com/Urigo/graphql-mesh/commit/209717f0b87a56326cfd37fb9f26cb1ccbc47b1a)]:
  - @graphql-mesh/runtime@0.42.0
  - @graphql-mesh/config@6.0.0

## 0.75.10

### Patch Changes

- [#4304](https://github.com/Urigo/graphql-mesh/pull/4304)
  [`e9a251cc8`](https://github.com/Urigo/graphql-mesh/commit/e9a251cc812dbe579a483b06be932e904891b752)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - WebSocket request must be under `req` for
  envelop context

- Updated dependencies
  [[`cbc00748e`](https://github.com/Urigo/graphql-mesh/commit/cbc00748e8538e17e83b1a858947ff6503c6d5c0),
  [`cbc00748e`](https://github.com/Urigo/graphql-mesh/commit/cbc00748e8538e17e83b1a858947ff6503c6d5c0),
  [`b162269f7`](https://github.com/Urigo/graphql-mesh/commit/b162269f70a90594962792ffaaa40d3a7ee9f4e4)]:
  - @graphql-mesh/config@5.1.8
  - @graphql-mesh/runtime@0.41.10
  - @graphql-mesh/types@0.79.0
  - @graphql-mesh/utils@0.38.0
  - @graphql-mesh/store@0.8.29

## 0.75.9

### Patch Changes

- [#4275](https://github.com/Urigo/graphql-mesh/pull/4275)
  [`a2e59dfdd`](https://github.com/Urigo/graphql-mesh/commit/a2e59dfdd70b8a7bc0e9d658ff1a53029757eaa2)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/code-file-loader@7.3.3` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.3)
    (was `7.3.2`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@8.10.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.10.0)
    (was `8.9.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@7.7.4` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.7.4) (was
    `7.7.3`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@7.5.2` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/7.5.2)
    (was `7.5.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/wrap@9.0.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/wrap/v/9.0.1) (was
    `9.0.0`, in `dependencies`)

* [#4295](https://github.com/Urigo/graphql-mesh/pull/4295)
  [`824bc114b`](https://github.com/Urigo/graphql-mesh/commit/824bc114b766eb2066e87ecd09802a56d580815d)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/core@2.6.2` ↗︎](https://www.npmjs.com/package/@graphql-codegen/core/v/2.6.2)
    (was `2.6.1`, in `dependencies`)

- [#4298](https://github.com/Urigo/graphql-mesh/pull/4298)
  [`991373717`](https://github.com/Urigo/graphql-mesh/commit/99137371708b7fe12b32dfcfe93d535507a7f968)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/wrap@9.0.4` ↗︎](https://www.npmjs.com/package/@graphql-tools/wrap/v/9.0.4) (was
    `9.0.1`, in `dependencies`)

- Updated dependencies
  [[`a2e59dfdd`](https://github.com/Urigo/graphql-mesh/commit/a2e59dfdd70b8a7bc0e9d658ff1a53029757eaa2),
  [`a2e59dfdd`](https://github.com/Urigo/graphql-mesh/commit/a2e59dfdd70b8a7bc0e9d658ff1a53029757eaa2),
  [`a2e59dfdd`](https://github.com/Urigo/graphql-mesh/commit/a2e59dfdd70b8a7bc0e9d658ff1a53029757eaa2),
  [`991373717`](https://github.com/Urigo/graphql-mesh/commit/99137371708b7fe12b32dfcfe93d535507a7f968),
  [`a2e59dfdd`](https://github.com/Urigo/graphql-mesh/commit/a2e59dfdd70b8a7bc0e9d658ff1a53029757eaa2),
  [`a2e59dfdd`](https://github.com/Urigo/graphql-mesh/commit/a2e59dfdd70b8a7bc0e9d658ff1a53029757eaa2),
  [`991373717`](https://github.com/Urigo/graphql-mesh/commit/99137371708b7fe12b32dfcfe93d535507a7f968),
  [`a2e59dfdd`](https://github.com/Urigo/graphql-mesh/commit/a2e59dfdd70b8a7bc0e9d658ff1a53029757eaa2),
  [`991373717`](https://github.com/Urigo/graphql-mesh/commit/99137371708b7fe12b32dfcfe93d535507a7f968)]:
  - @graphql-mesh/config@5.1.7
  - @graphql-mesh/cross-helpers@0.2.2
  - @graphql-mesh/runtime@0.41.9
  - @graphql-mesh/store@0.8.28
  - @graphql-mesh/types@0.78.8
  - @graphql-mesh/utils@0.37.9

## 0.75.8

### Patch Changes

- [#4263](https://github.com/Urigo/graphql-mesh/pull/4263)
  [`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-codegen/core@2.6.1` ↗︎](https://www.npmjs.com/package/@graphql-codegen/core/v/2.6.1)
    (was `2.6.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript@2.7.3` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript/v/2.7.3)
    (was `2.7.2`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-operations@2.5.3` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-operations/v/2.5.3)
    (was `2.5.2`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typed-document-node@2.3.3` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typed-document-node/v/2.3.3)
    (was `2.3.2`, in `dependencies`)
  - Updated dependency
    [`@graphql-codegen/typescript-resolvers@2.7.3` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-resolvers/v/2.7.3)
    (was `2.7.2`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/code-file-loader@7.3.2` ↗︎](https://www.npmjs.com/package/@graphql-tools/code-file-loader/v/7.3.2)
    (was `7.3.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@8.9.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/8.9.1)
    (was `8.9.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/load@7.7.3` ↗︎](https://www.npmjs.com/package/@graphql-tools/load/v/7.7.3) (was
    `7.7.1`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/graphql-file-loader@7.5.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/graphql-file-loader/v/7.5.1)
    (was `7.5.0`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/wrap@9.0.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/wrap/v/9.0.0) (was
    `8.5.1`, in `dependencies`)
  - Updated dependency [`graphql-ws@5.10.0` ↗︎](https://www.npmjs.com/package/graphql-ws/v/5.10.0)
    (was `5.9.1`, in `dependencies`)

* [#4267](https://github.com/Urigo/graphql-mesh/pull/4267)
  [`eb93907c7`](https://github.com/Urigo/graphql-mesh/commit/eb93907c7c7373a799397f0f7c659c72c44f2c7e)
  Thanks [@renovate](https://github.com/apps/renovate)! - ### Dependencies Updates
  - Updated dependency
    ([`@graphql-codegen/typescript-generic-sdk@3.0.0` ↗︎](https://www.npmjs.com/package/@graphql-codegen/typescript-generic-sdk/v/3.0.0))
    (was `2.5.0`, in `dependencies`)

- [#4270](https://github.com/Urigo/graphql-mesh/pull/4270)
  [`90edf18b8`](https://github.com/Urigo/graphql-mesh/commit/90edf18b850ef1b49df201ae412bcd9b3ce3c115)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - WebSocket clients mustn't provide
  `connectionParams`

- Updated dependencies
  [[`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73),
  [`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73),
  [`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73),
  [`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73),
  [`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73),
  [`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73),
  [`db10974ea`](https://github.com/Urigo/graphql-mesh/commit/db10974eaa422967b3ce0ff0101ae97bca3ebf73)]:
  - @graphql-mesh/config@5.1.6
  - @graphql-mesh/cross-helpers@0.2.1
  - @graphql-mesh/runtime@0.41.8
  - @graphql-mesh/store@0.8.27
  - @graphql-mesh/types@0.78.7
  - @graphql-mesh/utils@0.37.8

## 0.75.7

### Patch Changes

- Updated dependencies
  [[`760a60483`](https://github.com/Urigo/graphql-mesh/commit/760a60483c2a95a4453b043d97b72c0ee46e5c65)]:
  - @graphql-mesh/runtime@0.41.7

## 0.75.6

### Patch Changes

- [#4254](https://github.com/Urigo/graphql-mesh/pull/4254)
  [`fb2c0546f`](https://github.com/Urigo/graphql-mesh/commit/fb2c0546f4a3ec116d20f0f097052bfc25f44252)
  Thanks [@renovate](https://github.com/apps/renovate)! - ### Dependencies Updates
  - Updated dependency
    ([`tsconfig-paths@4.1.0` ↗︎](https://www.npmjs.com/package/tsconfig-paths/v/4.1.0)) (was `4.0.0`,
    in `dependencies`)

## 0.75.5

### Patch Changes

- Updated dependencies
  [[`02c018249`](https://github.com/Urigo/graphql-mesh/commit/02c0182498e60c78bee5c44c42dc897a739e8f18),
  [`f95036a33`](https://github.com/Urigo/graphql-mesh/commit/f95036a3360bd76d9f4b9e2725f4d344343fe41b)]:
  - @graphql-mesh/utils@0.37.7
  - @graphql-mesh/types@0.78.6
  - @graphql-mesh/config@5.1.5
  - @graphql-mesh/runtime@0.41.6
  - @graphql-mesh/store@0.8.26

## 0.75.4

### Patch Changes

- Updated dependencies [c88a34d82]
  - @graphql-mesh/types@0.78.5
  - @graphql-mesh/config@5.1.4
  - @graphql-mesh/runtime@0.41.5
  - @graphql-mesh/store@0.8.25
  - @graphql-mesh/utils@0.37.6

## 0.75.3

### Patch Changes

- Updated dependencies [a0adc23e9]
  - @graphql-mesh/config@5.1.3

## 0.75.2

### Patch Changes

- Updated dependencies [30d046724]
  - @graphql-mesh/utils@0.37.5
  - @graphql-mesh/config@5.1.2
  - @graphql-mesh/runtime@0.41.4
  - @graphql-mesh/store@0.8.24
  - @graphql-mesh/types@0.78.4

## 0.75.1

### Patch Changes

- 42d6c3f4d: Better logging of PORT selection
- Updated dependencies [738e2f378]
  - @graphql-mesh/types@0.78.3
  - @graphql-mesh/config@5.1.1
  - @graphql-mesh/runtime@0.41.3
  - @graphql-mesh/store@0.8.23
  - @graphql-mesh/utils@0.37.4

## 0.75.0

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

- Updated dependencies [be1f8e964]
- Updated dependencies [a2ef35c35]
  - @graphql-mesh/config@5.1.0
  - @graphql-mesh/types@0.78.2
  - @graphql-mesh/utils@0.37.3
  - @graphql-mesh/runtime@0.41.2
  - @graphql-mesh/store@0.8.22

## 0.74.2

### Patch Changes

- Updated dependencies [2e89d814b]
  - @graphql-mesh/runtime@0.41.1
  - @graphql-mesh/store@0.8.21
  - @graphql-mesh/config@5.0.1
  - @graphql-mesh/types@0.78.1
  - @graphql-mesh/utils@0.37.2

## 0.74.1

### Patch Changes

- Updated dependencies [6e6fd4ab7]
- Updated dependencies [ad22cbdac]
- Updated dependencies [bcd9355ee]
  - @graphql-mesh/utils@0.37.1
  - @graphql-mesh/config@5.0.0
  - @graphql-mesh/runtime@0.41.0
  - @graphql-mesh/types@0.78.0
  - @graphql-mesh/store@0.8.20

## 0.74.0

### Minor Changes

- 0401c7617: **Improvements on string interpolation ({env.sth} or {context.headers.sth}) for
  different environments**

  As we mention in most of our docs, we usually expect a key-value `header` object in the context.
  But Fetch-like environments don't have this kind of object but instead `Headers` object which is a
  kind `Map`. Now Mesh can detect this and automatically convert it to the key-value object
  especially for Yoga users.

  Also Mesh now handles `env` in a better way for non-Node environments;

  Consider `import.meta.env` as `env` if available, else take `globalThis` as `env`.

### Patch Changes

- Updated dependencies [66f5d0189]
- Updated dependencies [0401c7617]
- Updated dependencies [0401c7617]
  - @graphql-mesh/types@0.77.1
  - @graphql-mesh/cross-helpers@0.2.0
  - @graphql-mesh/runtime@0.40.0
  - @graphql-mesh/utils@0.37.0
  - @graphql-mesh/config@4.0.0
  - @graphql-mesh/store@0.8.19

## 0.73.4

### Patch Changes

- Updated dependencies [12e1e5d72]
- Updated dependencies [12e1e5d72]
- Updated dependencies [12e1e5d72]
  - @graphql-mesh/cross-helpers@0.1.7
  - @graphql-mesh/types@0.77.0
  - @graphql-mesh/config@3.0.1
  - @graphql-mesh/store@0.8.18
  - @graphql-mesh/utils@0.36.1
  - @graphql-mesh/runtime@0.39.1

## 0.73.3

### Patch Changes

- Updated dependencies [19d06f6c9]
- Updated dependencies [19d06f6c9]
- Updated dependencies [ee592adbf]
- Updated dependencies [a0950ac6f]
  - @graphql-mesh/utils@0.36.0
  - @graphql-mesh/config@3.0.0
  - @graphql-mesh/runtime@0.39.0
  - @graphql-mesh/types@0.76.0
  - @graphql-mesh/store@0.8.17

## 0.73.2

### Patch Changes

- Updated dependencies [d4754ad08]
- Updated dependencies [2df026e90]
  - @graphql-mesh/config@2.0.0
  - @graphql-mesh/runtime@0.38.0
  - @graphql-mesh/types@0.75.0
  - @graphql-mesh/store@0.8.16
  - @graphql-mesh/utils@0.35.7

## 0.73.1

### Patch Changes

- Updated dependencies [ed9ba7f48]
- Updated dependencies [ed9ba7f48]
  - @graphql-mesh/types@0.74.2
  - @graphql-mesh/utils@0.35.6
  - @graphql-mesh/config@1.0.1
  - @graphql-mesh/runtime@0.37.1
  - @graphql-mesh/store@0.8.15

## 0.73.0

### Minor Changes

- 4534e71ca: Use printSchemaWithDirectives in favor of printSchema to have directives in the printed
  schema

### Patch Changes

- Updated dependencies [ab93f1697]
  - @graphql-mesh/runtime@0.37.0
  - @graphql-mesh/config@1.0.0

## 0.72.1

### Patch Changes

- c402b2c97: Handle tsconfig.json files as JSON5
- Updated dependencies [41cfb46b4]
  - @graphql-mesh/config@0.37.6
  - @graphql-mesh/utils@0.35.5
  - @graphql-mesh/runtime@0.36.1
  - @graphql-mesh/store@0.8.14
  - @graphql-mesh/types@0.74.1

## 0.72.0

### Minor Changes

- 13b9b30f7: Add interpolation strings to the generated MeshContext type

### Patch Changes

- Updated dependencies [13b9b30f7]
  - @graphql-mesh/runtime@0.36.0
  - @graphql-mesh/string-interpolation@0.3.0
  - @graphql-mesh/types@0.74.0
  - @graphql-mesh/config@1.0.0
  - @graphql-mesh/utils@0.35.4
  - @graphql-mesh/store@0.8.13

## 0.71.5

### Patch Changes

- Updated dependencies [9733f490c]
  - @graphql-mesh/utils@0.35.3
  - @graphql-mesh/config@0.37.5
  - @graphql-mesh/runtime@0.35.4
  - @graphql-mesh/store@0.8.12
  - @graphql-mesh/types@0.73.3

## 0.71.4

### Patch Changes

- Updated dependencies [930bbd3ee]
- Updated dependencies [2332ee785]
  - @graphql-mesh/runtime@0.35.3
  - @graphql-mesh/config@0.37.4

## 0.71.3

### Patch Changes

- d17d55881: fix(cli/config): use correct logger prefix
- Updated dependencies [d17d55881]
  - @graphql-mesh/config@0.37.3

## 0.71.2

### Patch Changes

- 3c0366d2c: - Support import.meta.env instead of process.env for browsers
  - Ponyfill `util.inspect` only if it is not Node env
- Updated dependencies [3c0366d2c]
- Updated dependencies [3c0366d2c]
  - @graphql-mesh/config@0.37.2
  - @graphql-mesh/cross-helpers@0.1.6
  - @graphql-mesh/utils@0.35.2
  - @graphql-mesh/store@0.8.11
  - @graphql-mesh/runtime@0.35.2
  - @graphql-mesh/types@0.73.2

## 0.71.1

### Patch Changes

- Updated dependencies [abe9fcc41]
  - @graphql-mesh/utils@0.35.1
  - @graphql-mesh/config@0.37.1
  - @graphql-mesh/runtime@0.35.1
  - @graphql-mesh/store@0.8.10
  - @graphql-mesh/types@0.73.1

## 0.71.0

### Minor Changes

- 19a99c055: feat(cli/serve): Now you can configure proxy handling settings
- 974e703e2: Generate more readable code and cleanup the artifacts

  No more export `documentsInSDL`, use `documents` array instead coming from `MeshInstance` No more
  export `rawConfig` but instead `rawServeConfig` to expose `ServeConfig`

- 974e703e2: No longer import entire lodash library but instead individual smaller packages

### Patch Changes

- 974e703e2: Cleanup dependencies
- Updated dependencies [974e703e2]
- Updated dependencies [19a99c055]
- Updated dependencies [974e703e2]
- Updated dependencies [974e703e2]
- Updated dependencies [893d526ab]
- Updated dependencies [974e703e2]
  - @graphql-mesh/runtime@0.35.0
  - @graphql-mesh/store@0.8.9
  - @graphql-mesh/string-interpolation@0.2.0
  - @graphql-mesh/types@0.73.0
  - @graphql-mesh/utils@0.35.0
  - @graphql-mesh/config@0.37.0
  - @graphql-mesh/cross-helpers@0.1.5

## 0.70.4

### Patch Changes

- Updated dependencies [43eb3d2c2]
  - @graphql-mesh/utils@0.34.10
  - @graphql-mesh/config@0.36.5
  - @graphql-mesh/runtime@0.34.10
  - @graphql-mesh/store@0.8.8
  - @graphql-mesh/types@0.72.5

## 0.70.3

### Patch Changes

- 55ad5ea44: Cleanup generated artifacts
- Updated dependencies [55ad5ea44]
- Updated dependencies [55ad5ea44]
  - @graphql-mesh/config@0.36.4
  - @graphql-mesh/cross-helpers@0.1.4
  - @graphql-mesh/utils@0.34.9
  - @graphql-mesh/store@0.8.7
  - @graphql-mesh/runtime@0.34.9
  - @graphql-mesh/types@0.72.4

## 0.70.2

### Patch Changes

- Updated dependencies [31efa964e]
  - @graphql-mesh/utils@0.34.8
  - @graphql-mesh/config@0.36.3
  - @graphql-mesh/runtime@0.34.8
  - @graphql-mesh/store@0.8.6
  - @graphql-mesh/types@0.72.3

## 0.70.1

### Patch Changes

- 66b9b3ddc: Prefer JS while loading modules from TS files
- 66b9b3ddc: Avoid \_\_dirname if possible
- Updated dependencies [66b9b3ddc]
  - @graphql-mesh/cross-helpers@0.1.3
  - @graphql-mesh/store@0.8.5
  - @graphql-mesh/config@0.36.2
  - @graphql-mesh/utils@0.34.7
  - @graphql-mesh/types@0.72.2
  - @graphql-mesh/runtime@0.34.7

## 0.70.0

### Minor Changes

- f7dda8637: Enable JS output

## 0.69.2

### Patch Changes

- Updated dependencies [b9beacca2]
  - @graphql-mesh/utils@0.34.6
  - @graphql-mesh/config@0.36.1
  - @graphql-mesh/runtime@0.34.6
  - @graphql-mesh/store@0.8.4
  - @graphql-mesh/types@0.72.1

## 0.69.1

### Patch Changes

- Updated dependencies [efe797ff9]
- Updated dependencies [fa2542468]
  - @graphql-mesh/runtime@0.34.5
  - @graphql-mesh/config@0.36.0
  - @graphql-mesh/types@0.72.0
  - @graphql-mesh/store@0.8.3
  - @graphql-mesh/utils@0.34.5

## 0.69.0

### Minor Changes

- ac2f700bf: SDK Factory function no longer returns promise and export execute in artifacts

### Patch Changes

- Updated dependencies [ddbbec8a8]
  - @graphql-mesh/utils@0.34.4
  - @graphql-mesh/config@0.35.4
  - @graphql-mesh/runtime@0.34.4
  - @graphql-mesh/store@0.8.2
  - @graphql-mesh/types@0.71.4

## 0.68.4

### Patch Changes

- Updated dependencies [2e9addd80]
  - @graphql-mesh/utils@0.34.3
  - @graphql-mesh/config@0.35.3
  - @graphql-mesh/runtime@0.34.3
  - @graphql-mesh/store@0.8.1
  - @graphql-mesh/types@0.71.3

## 0.68.3

### Patch Changes

- c1a7c1c09: fix(cli): throw import error as promise rejection

## 0.68.2

### Patch Changes

- Updated dependencies [8c8b304e5]
  - @graphql-mesh/store@0.8.0
  - @graphql-mesh/config@0.35.2
  - @graphql-mesh/types@0.71.2
  - @graphql-mesh/runtime@0.34.2
  - @graphql-mesh/utils@0.34.2

## 0.68.1

### Patch Changes

- 7856f92d3: Bump all packages
- Updated dependencies [7856f92d3]
  - @graphql-mesh/config@0.35.1
  - @graphql-mesh/cross-helpers@0.1.2
  - @graphql-mesh/runtime@0.34.1
  - @graphql-mesh/store@0.7.8
  - @graphql-mesh/types@0.71.1
  - @graphql-mesh/utils@0.34.1

## 0.68.0

### Minor Changes

- f963b57ce: Improve Logging Experience

### Patch Changes

- Updated dependencies [f963b57ce]
- Updated dependencies [0644f31f2]
- Updated dependencies [331b62637]
- Updated dependencies [331b62637]
- Updated dependencies [331b62637]
- Updated dependencies [331b62637]
  - @graphql-mesh/config@0.35.0
  - @graphql-mesh/runtime@0.34.0
  - @graphql-mesh/types@0.71.0
  - @graphql-mesh/utils@0.34.0
  - @graphql-mesh/store@0.7.7

## 0.67.6

### Patch Changes

- Updated dependencies [cf0836a64]
  - @graphql-mesh/cross-helpers@0.1.1
  - @graphql-mesh/config@0.34.6
  - @graphql-mesh/store@0.7.6
  - @graphql-mesh/utils@0.33.6
  - @graphql-mesh/types@0.70.6
  - @graphql-mesh/runtime@0.33.15

## 0.67.5

### Patch Changes

- Updated dependencies [b974d9bd0]
  - @graphql-mesh/runtime@0.33.14
  - @graphql-mesh/config@0.34.5

## 0.67.4

### Patch Changes

- 36d363d2f: fix(cli): improve GraphQL Server
- Updated dependencies [c0387e8ac]
- Updated dependencies [decbe5fbb]
  - @graphql-mesh/runtime@0.33.13
  - @graphql-mesh/store@0.7.5
  - @graphql-mesh/config@0.34.4
  - @graphql-mesh/types@0.70.5
  - @graphql-mesh/utils@0.33.5

## 0.67.3

### Patch Changes

- 35a55e841: Bump GraphQL Tools packages
- Updated dependencies [35a55e841]
  - @graphql-mesh/config@0.34.3
  - @graphql-mesh/runtime@0.33.12
  - @graphql-mesh/store@0.7.4
  - @graphql-mesh/types@0.70.4
  - @graphql-mesh/utils@0.33.4

## 0.67.2

### Patch Changes

- Updated dependencies [1dbe6b6c3]
  - @graphql-mesh/runtime@0.33.11
  - @graphql-mesh/config@0.34.2

## 0.67.1

### Patch Changes

- Updated dependencies [4fa959de3]
  - @graphql-mesh/store@0.7.3
  - @graphql-mesh/config@0.34.1
  - @graphql-mesh/types@0.70.3
  - @graphql-mesh/runtime@0.33.10
  - @graphql-mesh/utils@0.33.3

## 0.67.0

### Minor Changes

- 101adc246: Allow custom package prefixes besides @graphql-mesh/\*

### Patch Changes

- Updated dependencies [101adc246]
  - @graphql-mesh/config@0.34.0

## 0.66.2

### Patch Changes

- b02f5b008: enhance(cli): leave body parsing to yoga and cache dns with mesh caching
- Updated dependencies [b02f5b008]
  - @graphql-mesh/types@0.70.2
  - @graphql-mesh/config@0.33.5
  - @graphql-mesh/runtime@0.33.9
  - @graphql-mesh/store@0.7.2
  - @graphql-mesh/utils@0.33.2

## 0.66.1

### Patch Changes

- Updated dependencies [2d5c6c72a]
  - @graphql-mesh/config@0.33.4
  - @graphql-mesh/runtime@0.33.8
  - @graphql-mesh/store@0.7.1
  - @graphql-mesh/types@0.70.1
  - @graphql-mesh/utils@0.33.1

## 0.66.0

### Minor Changes

- d567be7b5: feat(cli/store): ability to store artifacts as JSON instead of TS

### Patch Changes

- Updated dependencies [d567be7b5]
- Updated dependencies [d567be7b5]
  - @graphql-mesh/types@0.70.0
  - @graphql-mesh/utils@0.33.0
  - @graphql-mesh/store@0.7.0
  - @graphql-mesh/config@0.33.3
  - @graphql-mesh/runtime@0.33.7

## 0.65.0

### Minor Changes

- e472a868c: cli(serve): Yoga v2

## 0.64.2

### Patch Changes

- Updated dependencies [f30dba61e]
  - @graphql-mesh/types@0.69.0
  - @graphql-mesh/config@0.33.2
  - @graphql-mesh/runtime@0.33.6
  - @graphql-mesh/store@0.6.2
  - @graphql-mesh/utils@0.32.2

## 0.64.1

### Patch Changes

- Updated dependencies [be61de529]
  - @graphql-mesh/types@0.68.3
  - @graphql-mesh/config@0.33.1
  - @graphql-mesh/runtime@0.33.5
  - @graphql-mesh/store@0.6.1
  - @graphql-mesh/utils@0.32.1

## 0.64.0

### Minor Changes

- 67fb11706: enhance: improve cross-platform support

### Patch Changes

- Updated dependencies [b1a6df928]
- Updated dependencies [67fb11706]
  - @graphql-mesh/types@0.68.2
  - @graphql-mesh/config@0.33.0
  - @graphql-mesh/store@0.6.0
  - @graphql-mesh/utils@0.32.0
  - @graphql-mesh/runtime@0.33.4

## 0.63.0

### Minor Changes

- b2c537c2a: feat - cross-platform support

### Patch Changes

- Updated dependencies [b2c537c2a]
  - @graphql-mesh/config@0.32.0
  - @graphql-mesh/store@0.5.0
  - @graphql-mesh/utils@0.31.0
  - @graphql-mesh/cross-helpers@0.1.0
  - @graphql-mesh/types@0.68.1
  - @graphql-mesh/runtime@0.33.3

## 0.62.2

### Patch Changes

- afdac7faf: fix artifacts and add tests for artifact usage
- Updated dependencies [6c318b91a]
- Updated dependencies [afdac7faf]
  - @graphql-mesh/types@0.68.0
  - @graphql-mesh/runtime@0.33.2
  - @graphql-mesh/config@0.31.12
  - @graphql-mesh/store@0.4.2
  - @graphql-mesh/utils@0.30.2

## 0.62.1

### Patch Changes

- Updated dependencies [4c7b90a87]
  - @graphql-mesh/store@0.4.1
  - @graphql-mesh/config@0.31.11
  - @graphql-mesh/types@0.67.1
  - @graphql-mesh/runtime@0.33.1
  - @graphql-mesh/utils@0.30.1

## 0.62.0

### Minor Changes

- 01bac6bb5: enhance: reduce memory consumption

### Patch Changes

- 01bac6bb5: fix - align graphql-tools versions
- Updated dependencies [01bac6bb5]
- Updated dependencies [01bac6bb5]
  - @graphql-mesh/config@0.31.10
  - @graphql-mesh/runtime@0.33.0
  - @graphql-mesh/store@0.4.0
  - @graphql-mesh/types@0.67.0
  - @graphql-mesh/utils@0.30.0

## 0.61.0

### Minor Changes

- 268db0462: feat: persisted queries

### Patch Changes

- Updated dependencies [268db0462]
  - @graphql-mesh/runtime@0.32.0
  - @graphql-mesh/utils@0.29.0
  - @graphql-mesh/config@0.31.9
  - @graphql-mesh/store@0.3.29
  - @graphql-mesh/types@0.66.6

## 0.60.3

### Patch Changes

- 7523aa78b: fix(cli): remove extra document node import

## 0.60.2

### Patch Changes

- Updated dependencies [2ffb1f287]
  - @graphql-mesh/types@0.66.5
  - @graphql-mesh/config@0.31.8
  - @graphql-mesh/runtime@0.31.13
  - @graphql-mesh/store@0.3.28
  - @graphql-mesh/utils@0.28.5

## 0.60.1

### Patch Changes

- 634363331: fix: bump wrap and url-loader packages
- Updated dependencies [6d2d46480]
- Updated dependencies [634363331]
  - @graphql-mesh/types@0.66.4
  - @graphql-mesh/runtime@0.31.12
  - @graphql-mesh/config@0.31.7
  - @graphql-mesh/store@0.3.27
  - @graphql-mesh/utils@0.28.4

## 0.60.0

### Minor Changes

- d7fac7dc6: feat(cli): strip json5 comments before parsing tsconfig files

### Patch Changes

- 9fad7c250: support `.meshrc.ts` config files
  - @graphql-mesh/config@0.31.6

## 0.59.5

### Patch Changes

- Updated dependencies [f11d8b9c8]
  - @graphql-mesh/config@0.31.5
  - @graphql-mesh/runtime@0.31.11
  - @graphql-mesh/store@0.3.26
  - @graphql-mesh/types@0.66.3
  - @graphql-mesh/utils@0.28.3

## 0.59.4

### Patch Changes

- Updated dependencies [fb876e99c]
  - @graphql-mesh/runtime@0.31.10
  - @graphql-mesh/types@0.66.2
  - @graphql-mesh/utils@0.28.2
  - @graphql-mesh/config@0.31.4
  - @graphql-mesh/store@0.3.25

## 0.59.3

### Patch Changes

- Updated dependencies [81a9b9f69]
  - @graphql-mesh/config@0.31.3

## 0.59.2

### Patch Changes

- Updated dependencies [b9cb28503]
  - @graphql-mesh/config@0.31.2

## 0.59.1

### Patch Changes

- Updated dependencies [98ff961ff]
  - @graphql-mesh/types@0.66.1
  - @graphql-mesh/config@0.31.1
  - @graphql-mesh/runtime@0.31.9
  - @graphql-mesh/utils@0.28.1
  - @graphql-mesh/store@0.3.24

## 0.59.0

### Minor Changes

- 81ee06bae: feat(cli): respect tsconfig for package.json type=module

## 0.58.0

### Minor Changes

- 6f07de8fe: feat(cli/config): add customization options to CLI

### Patch Changes

- 6f07de8fe: fix: do not import process from env
- b481fbc39: enhance: add tslib to dependencies to reduce bundle size
- Updated dependencies [6f07de8fe]
- Updated dependencies [6f07de8fe]
- Updated dependencies [6f07de8fe]
- Updated dependencies [b481fbc39]
  - @graphql-mesh/config@0.31.0
  - @graphql-mesh/types@0.66.0
  - @graphql-mesh/utils@0.28.0
  - @graphql-mesh/runtime@0.31.8
  - @graphql-mesh/store@0.3.23

## 0.57.1

### Patch Changes

- Updated dependencies [21de17a3d]
- Updated dependencies [3f4bb09a9]
  - @graphql-mesh/types@0.65.0
  - @graphql-mesh/utils@0.27.9
  - @graphql-mesh/config@0.30.7
  - @graphql-mesh/runtime@0.31.7
  - @graphql-mesh/store@0.3.22

## 0.57.0

### Minor Changes

- e8ac57ff6: feat(serve): automatic dnscaching

### Patch Changes

- Updated dependencies [8b8eb5158]
- Updated dependencies [8b8eb5158]
  - @graphql-mesh/types@0.64.2
  - @graphql-mesh/config@0.30.6
  - @graphql-mesh/runtime@0.31.6
  - @graphql-mesh/utils@0.27.8
  - @graphql-mesh/store@0.3.21

## 0.56.3

### Patch Changes

- Updated dependencies [ca6bb5ff3]
  - @graphql-mesh/utils@0.27.7
  - @graphql-mesh/config@0.30.5
  - @graphql-mesh/runtime@0.31.5
  - @graphql-mesh/store@0.3.20
  - @graphql-mesh/types@0.64.1

## 0.56.2

### Patch Changes

- 9f2423979: fix(serve): expose node request headers, cookies, response object

## 0.56.1

### Patch Changes

- 738ed5ce4: fix(cli/serve): bump Yoga to fix upload issue
- c84d9e95e: enhance(cli): remove graphql-helix dependency
- c84d9e95e: fix(cli/runtime): print stacktrace of error objects instead of inspecting them
- Updated dependencies [c84d9e95e]
  - @graphql-mesh/runtime@0.31.4
  - @graphql-mesh/config@0.30.4

## 0.56.0

### Minor Changes

- 08b250e04: feat(cli/serve): replace graphql-helix&graphql-upload with graphql-yoga

### Patch Changes

- ea4be4b43: fix(serve): disable maskederrors for now
- Updated dependencies [08b250e04]
  - @graphql-mesh/types@0.64.0
  - @graphql-mesh/config@0.30.3
  - @graphql-mesh/runtime@0.31.3
  - @graphql-mesh/utils@0.27.6
  - @graphql-mesh/store@0.3.19

## 0.55.2

### Patch Changes

- 1815865c3: fix: bump fixed graphql-tools
- Updated dependencies [1815865c3]
  - @graphql-mesh/config@0.30.2
  - @graphql-mesh/runtime@0.31.2
  - @graphql-mesh/store@0.3.18
  - @graphql-mesh/types@0.63.1
  - @graphql-mesh/utils@0.27.5

## 0.55.1

### Patch Changes

- f202f53af: fix: bump wrap package and throw better error message in case of missing selectionSet
  for unmatching return types
- Updated dependencies [f202f53af]
- Updated dependencies [f0f2b69a0]
- Updated dependencies [f0f2b69a0]
  - @graphql-mesh/runtime@0.31.1
  - @graphql-mesh/config@0.30.1

## 0.55.0

### Minor Changes

- b6eca9baa: feat(serve): use YogaGraphiQL instead of custom GraphiQL package

### Patch Changes

- Updated dependencies [b6eca9baa]
- Updated dependencies [b6eca9baa]
  - @graphql-mesh/types@0.63.0
  - @graphql-mesh/config@0.30.0
  - @graphql-mesh/runtime@0.31.0
  - @graphql-mesh/utils@0.27.4
  - @graphql-mesh/store@0.3.17

## 0.54.4

### Patch Changes

- Updated dependencies [0d43ecf19]
  - @graphql-mesh/runtime@0.30.4
  - @graphql-mesh/types@0.62.2
  - @graphql-mesh/config@0.29.5
  - @graphql-mesh/utils@0.27.3
  - @graphql-mesh/store@0.3.16

## 0.54.3

### Patch Changes

- Updated dependencies [3272bb516]
  - @graphql-mesh/runtime@0.30.3
  - @graphql-mesh/config@0.29.4

## 0.54.2

### Patch Changes

- 2bf6930b7: fix(cli/artifacts): ignore tsConfig if compilerOptions not present
- 447bc3697: fix(types): add missing store dependency
- Updated dependencies [c71b29004]
- Updated dependencies [447bc3697]
  - @graphql-mesh/utils@0.27.2
  - @graphql-mesh/types@0.62.1
  - @graphql-mesh/config@0.29.3
  - @graphql-mesh/runtime@0.30.2
  - @graphql-mesh/store@0.3.15

## 0.54.1

### Patch Changes

- Updated dependencies [fcbd12a35]
- Updated dependencies [fcbd12a35]
  - @graphql-mesh/utils@0.27.1
  - @graphql-mesh/runtime@0.30.1
  - @graphql-mesh/config@0.29.2
  - @graphql-mesh/store@0.3.14

## 0.54.0

### Minor Changes

- 49e9ca808: feat(cli): skip type check for artifacts

## 0.53.2

### Patch Changes

- 813f6761c: fix(cli): use defaultImportFn if importFn isn't provided

## 0.53.1

### Patch Changes

- 080929554: fix(cli): write schema.graphql with printSchema

## 0.53.0

### Minor Changes

- 900a01355: Support YAML include
- 900a01355: feat(serve-source): use the same server for serve-source cmd

### Patch Changes

- Updated dependencies [900a01355]
- Updated dependencies [900a01355]
  - @graphql-mesh/utils@0.27.0
  - @graphql-mesh/runtime@0.30.0
  - @graphql-mesh/config@0.29.1
  - @graphql-mesh/store@0.3.13

## 0.52.0

### Minor Changes

- 66ca1a366: feat(cli): ability to provide custom codegen config

### Patch Changes

- Updated dependencies [66ca1a366]
  - @graphql-mesh/config@0.29.0
  - @graphql-mesh/runtime@0.29.3
  - @graphql-mesh/utils@0.26.4
  - @graphql-mesh/store@0.3.12

## 0.51.2

### Patch Changes

- 572d0f1ab: fix(cli): do not delete existing artifacts on dev mode

## 0.51.1

### Patch Changes

- @graphql-mesh/config@0.28.1
- @graphql-mesh/runtime@0.29.2
- @graphql-mesh/utils@0.26.3
- @graphql-mesh/store@0.3.11

## 0.51.0

### Minor Changes

- fb63fa534: feat(cli): build TS artifacts in development mode

## 0.50.0

### Minor Changes

- 020431bdc: feat(cli): ignore ts errors in artifacts
- 020431bdc: feat(cli): built-in typescript support
- 020431bdc: feat(cli): add field descriptions to InContext SDK

### Patch Changes

- Updated dependencies [020431bdc]
  - @graphql-mesh/config@0.28.0
  - @graphql-mesh/runtime@0.29.1
  - @graphql-mesh/utils@0.26.2
  - @graphql-mesh/store@0.3.10

## 0.49.0

### Minor Changes

- 6601a949e: feat(runtime): export ServeMeshOption for custom server handler

### Patch Changes

- Updated dependencies [113091148]
- Updated dependencies [6601a949e]
- Updated dependencies [6601a949e]
  - @graphql-mesh/utils@0.26.1
  - @graphql-mesh/runtime@0.29.0
  - @graphql-mesh/config@0.27.5
  - @graphql-mesh/store@0.3.9

## 0.48.1

### Patch Changes

- 2ee6025e2: fix(server): fork=1 should spawn 1 child process

## 0.48.0

### Minor Changes

- 3b0919137: feat(cli): serve-source command to serve individual sources

## 0.47.0

### Minor Changes

- e30494c95: feat: better error messages

## 0.46.1

### Patch Changes

- Updated dependencies [f60bcb083]
- Updated dependencies [56e2257fa]
- Updated dependencies [56e2257fa]
  - @graphql-mesh/runtime@0.28.0
  - @graphql-mesh/utils@0.26.0
  - @graphql-mesh/config@0.27.4
  - @graphql-mesh/store@0.3.8

## 0.46.0

### Minor Changes

- 2b876f2b8: feat(core): re-enable leaf serialization and custom JSON serializer during execution

### Patch Changes

- Updated dependencies [2b876f2b8]
  - @graphql-mesh/utils@0.25.0
  - @graphql-mesh/config@0.27.3
  - @graphql-mesh/runtime@0.27.1
  - @graphql-mesh/store@0.3.7

## 0.45.0

### Minor Changes

- d907351c5: feat(cli): hostname defaults to 0.0.0.0 to support Docker
- 80eb8e92b: feat(SDK): use JIT SDK instead of regular generic SDK

### Patch Changes

- Updated dependencies [d907351c5]
- Updated dependencies [80eb8e92b]
  - @graphql-mesh/utils@0.24.2
  - @graphql-mesh/runtime@0.27.0
  - @graphql-mesh/config@0.27.2
  - @graphql-mesh/store@0.3.6

## 0.44.5

### Patch Changes

- Updated dependencies [26d685f2a]
  - @graphql-mesh/utils@0.24.1
  - @graphql-mesh/config@0.27.1
  - @graphql-mesh/runtime@0.26.10
  - @graphql-mesh/store@0.3.5

## 0.44.4

### Patch Changes

- Updated dependencies [cfca98d34]
  - @graphql-mesh/config@0.27.0
  - @graphql-mesh/utils@0.24.0
  - @graphql-mesh/runtime@0.26.9
  - @graphql-mesh/store@0.3.4

## 0.44.3

### Patch Changes

- Updated dependencies [5666484d6]
  - @graphql-mesh/utils@0.23.0
  - @graphql-mesh/config@0.26.3
  - @graphql-mesh/runtime@0.26.8
  - @graphql-mesh/store@0.3.3

## 0.44.2

### Patch Changes

- Updated dependencies [6c216c309]
  - @graphql-mesh/utils@0.22.2
  - @graphql-mesh/config@0.26.2
  - @graphql-mesh/runtime@0.26.7
  - @graphql-mesh/store@0.3.2

## 0.44.1

### Patch Changes

- c22eb1b5e: feat(playground): embed GraphQL Mesh logo in GraphiQL
- Updated dependencies [c22eb1b5e]
  - @graphql-mesh/utils@0.22.1
  - @graphql-mesh/config@0.26.1
  - @graphql-mesh/runtime@0.26.6
  - @graphql-mesh/store@0.3.1

## 0.44.0

### Minor Changes

- ec0d1d639: enhance: avoid sync require but collect import sync

### Patch Changes

- 1cc0acb9a: fix: normalize imported modules
- Updated dependencies [ec0d1d639]
- Updated dependencies [ec0d1d639]
- Updated dependencies [1cc0acb9a]
  - @graphql-mesh/store@0.3.0
  - @graphql-mesh/config@0.26.0
  - @graphql-mesh/utils@0.22.0
  - @graphql-mesh/runtime@0.26.5

## 0.43.6

### Patch Changes

- 5555daf59: enhance(cli): show field nodes as SDL
- Updated dependencies [3bded2bad]
  - @graphql-mesh/runtime@0.26.4
  - @graphql-mesh/config@0.25.5

## 0.43.5

### Patch Changes

- c5fdaf06a: fix(playground): do not send specifiedByUrl in introspection
  - @graphql-mesh/config@0.25.4
  - @graphql-mesh/runtime@0.26.3
  - @graphql-mesh/utils@0.21.1
  - @graphql-mesh/store@0.2.3

## 0.43.4

### Patch Changes

- Updated dependencies [875d0e48d]
  - @graphql-mesh/utils@0.21.0
  - @graphql-mesh/config@0.25.3
  - @graphql-mesh/runtime@0.26.2
  - @graphql-mesh/store@0.2.2

## 0.43.3

### Patch Changes

- 761b16ed9: fix(serve): fix critical bug
  - @graphql-mesh/config@0.25.2
  - @graphql-mesh/runtime@0.26.1
  - @graphql-mesh/utils@0.20.1
  - @graphql-mesh/store@0.2.1

## 0.43.2

### Patch Changes

- Updated dependencies [0f476c201]
  - @graphql-mesh/runtime@0.26.0
  - @graphql-mesh/config@0.25.1

## 0.43.1

### Patch Changes

- 588fe51aa: fix(playground): Fix v16 support by patching graphql-language server

## 0.43.0

### Minor Changes

- 09f81dd74: GraphQL v16 compatibility
- 09f81dd74: GraphQL v16 compability

### Patch Changes

- Updated dependencies [09f81dd74]
- Updated dependencies [267573a16]
- Updated dependencies [09f81dd74]
  - @graphql-mesh/config@0.25.0
  - @graphql-mesh/runtime@0.25.0
  - @graphql-mesh/store@0.2.0
  - @graphql-mesh/utils@0.20.0

## 0.42.6

### Patch Changes

- dcda7e17c: fix(playground): bump graphql-tools/url-loader to fix subscriptions issues

## 0.42.5

### Patch Changes

- ae24a2969: chore(cli-serve/playground): update graphql-helix and url-loader
- Updated dependencies [0dc08e5cc]
  - @graphql-mesh/utils@0.19.0
  - @graphql-mesh/config@0.24.4
  - @graphql-mesh/runtime@0.24.1
  - @graphql-mesh/store@0.1.19

## 0.42.4

### Patch Changes

- Updated dependencies [eb3f68e4d]
  - @graphql-mesh/runtime@0.24.0
  - @graphql-mesh/config@0.24.3

## 0.42.3

### Patch Changes

- Updated dependencies [f04d44327]
  - @graphql-mesh/config@0.24.2

## 0.42.2

### Patch Changes

- 963e064f0: chore: update scalars to support included codegen support

## 0.42.1

### Patch Changes

- Updated dependencies [3a90e217e]
  - @graphql-mesh/config@0.24.1
  - @graphql-mesh/runtime@0.23.1
  - @graphql-mesh/utils@0.18.1
  - @graphql-mesh/store@0.1.18

## 0.42.0

### Minor Changes

- 4ec7a14ba: enhance: memoize parse/print document node
- 811960cdc: feat(runtime): use factory functions for debug messages
- 811960cdc: feat(cli): interpolate pubSubTopic for webhooks

### Patch Changes

- Updated dependencies [4ec7a14ba]
- Updated dependencies [811960cdc]
  - @graphql-mesh/config@0.24.0
  - @graphql-mesh/runtime@0.23.0
  - @graphql-mesh/utils@0.18.0
  - @graphql-mesh/store@0.1.17

## 0.41.0

### Minor Changes

- 256abf5f7: enhance: do not use context of orchestrator but internally

### Patch Changes

- Updated dependencies [256abf5f7]
  - @graphql-mesh/runtime@0.22.0
  - @graphql-mesh/config@0.23.8
  - @graphql-mesh/utils@0.17.2
  - @graphql-mesh/store@0.1.16

## 0.40.2

### Patch Changes

- @graphql-mesh/config@0.23.7
- @graphql-mesh/runtime@0.21.2
- @graphql-mesh/utils@0.17.1
- @graphql-mesh/store@0.1.15

## 0.40.1

### Patch Changes

- Updated dependencies [7bd145769]
  - @graphql-mesh/utils@0.17.0
  - @graphql-mesh/config@0.23.6
  - @graphql-mesh/runtime@0.21.1
  - @graphql-mesh/store@0.1.14

## 0.40.0

### Minor Changes

- 4263ed47e: feat(cli-validate): success message if validation doesn't fail

### Patch Changes

- Updated dependencies [472c5887b]
- Updated dependencies [4263ed47e]
  - @graphql-mesh/utils@0.16.3
  - @graphql-mesh/runtime@0.21.0
  - @graphql-mesh/config@0.23.5
  - @graphql-mesh/store@0.1.13

## 0.39.0

### Minor Changes

- f1d580ddb: feat(json-schema): correct scalar types for json schema sources

## 0.38.4

### Patch Changes

- @graphql-mesh/config@0.23.4
- @graphql-mesh/runtime@0.20.2
- @graphql-mesh/utils@0.16.2
- @graphql-mesh/store@0.1.12

## 0.38.3

### Patch Changes

- Updated dependencies [46a4f7b73]
- Updated dependencies [aa804d043]
  - @graphql-mesh/utils@0.16.1
  - @graphql-mesh/config@0.23.3
  - @graphql-mesh/runtime@0.20.1
  - @graphql-mesh/store@0.1.11

## 0.38.2

### Patch Changes

- @graphql-mesh/config@0.23.2

## 0.38.1

### Patch Changes

- @graphql-mesh/config@0.23.1

## 0.38.0

### Minor Changes

- 9eff8a396: enhance(logging): ability to filter debug messages

### Patch Changes

- Updated dependencies [9eff8a396]
  - @graphql-mesh/config@0.23.0
  - @graphql-mesh/runtime@0.20.0
  - @graphql-mesh/utils@0.16.0
  - @graphql-mesh/store@0.1.10

## 0.37.0

### Minor Changes

- f4f30741d: enhance(artifacts): no more execute additional resolvers during build

### Patch Changes

- Updated dependencies [f4f30741d]
- Updated dependencies [f4f30741d]
  - @graphql-mesh/config@0.22.0
  - @graphql-mesh/utils@0.15.0
  - @graphql-mesh/runtime@0.19.1
  - @graphql-mesh/store@0.1.9

## 0.36.0

### Minor Changes

- f23820ed0: feat(types): update in-context SDK types

### Patch Changes

- Updated dependencies [4545fe72d]
- Updated dependencies [d189b4034]
- Updated dependencies [06d688e70]
  - @graphql-mesh/config@0.21.0
  - @graphql-mesh/runtime@0.19.0
  - @graphql-mesh/utils@0.14.0
  - @graphql-mesh/store@0.1.8

## 0.35.1

### Patch Changes

- fc51c574d: Dependency updates
- Updated dependencies [fc51c574d]
  - @graphql-mesh/config@0.20.1
  - @graphql-mesh/runtime@0.18.7
  - @graphql-mesh/store@0.1.7
  - @graphql-mesh/utils@0.13.7

## 0.35.0

### Minor Changes

- 3ddf29c8e: enhance(config/cli): breaking change by moving findAndParseConfig to cli package and
  remove parseConfig

### Patch Changes

- 01bfd65de: fix(cli): fix windows path issue
- e433731cd: fix(cli): fix handling imports inside artifacts
- Updated dependencies [3ddf29c8e]
  - @graphql-mesh/config@0.20.0

## 0.34.3

### Patch Changes

- 1928246f8: Fixed a regression causing code generation using mesh build to fail on Windows

## 0.34.2

### Patch Changes

- 6f0c05145: Spread WebSocket `connectionParams` to upgrade request headers
  - @graphql-mesh/config@0.19.8
  - @graphql-mesh/runtime@0.18.6
  - @graphql-mesh/utils@0.13.6
  - @graphql-mesh/store@0.1.6

## 0.34.1

### Patch Changes

- Updated dependencies [7080a2f1d]
  - @graphql-mesh/utils@0.13.5
  - @graphql-mesh/config@0.19.7
  - @graphql-mesh/runtime@0.18.5
  - @graphql-mesh/store@0.1.5

## 0.34.0

### Minor Changes

- 6266d1774: feat(cli): ability to use a custom server handler
- 2b8dae1cb: feat(cli): generate operations for sdk

### Patch Changes

- 0c97b4b75: fix(config): Yarn PnP Support
- Updated dependencies [cb70939cc]
- Updated dependencies [0c97b4b75]
  - @graphql-mesh/runtime@0.18.4
  - @graphql-mesh/config@0.19.6
  - @graphql-mesh/utils@0.13.4
  - @graphql-mesh/store@0.1.4

## 0.33.3

### Patch Changes

- @graphql-mesh/config@0.19.5
- @graphql-mesh/runtime@0.18.3
- @graphql-mesh/utils@0.13.3
- @graphql-mesh/store@0.1.3

## 0.33.2

### Patch Changes

- 0d7d56d83: fix(cli): revert strict() which stopped working randomly

## 0.33.1

### Patch Changes

- 83da97053: fix(cli): do not compile external ts files
- Updated dependencies [49c8ceb38]
  - @graphql-mesh/runtime@0.18.2
  - @graphql-mesh/utils@0.13.2
  - @graphql-mesh/config@0.19.4
  - @graphql-mesh/store@0.1.2

## 0.33.0

### Minor Changes

- 4a04492d6: enhance(cli): generate d.ts and js files instead of ts code file

### Patch Changes

- @graphql-mesh/config@0.19.3
- @graphql-mesh/runtime@0.18.1
- @graphql-mesh/utils@0.13.1
- @graphql-mesh/store@0.1.1

## 0.32.3

### Patch Changes

- Updated dependencies [e42206753]
  - @graphql-mesh/config@0.19.2

## 0.32.2

### Patch Changes

- 2a449e797: fix(cli): respect build cwd
- 3c5c45c8e: enhance(cli): add a warning to old serve command

## 0.32.1

### Patch Changes

- Updated dependencies [a5f086a58]
  - @graphql-mesh/config@0.19.1

## 0.32.0

### Minor Changes

- e5fdcfdcc: fix(config): do not ignore additional resolvers while building artifacts

### Patch Changes

- Updated dependencies [e5fdcfdcc]
  - @graphql-mesh/config@0.19.0
  - @graphql-mesh/runtime@0.18.0

## 0.31.0

### Minor Changes

- 885ea439a: New MeshStore approach

### Patch Changes

- Updated dependencies [885ea439a]
- Updated dependencies [d8051f87d]
  - @graphql-mesh/config@0.18.0
  - @graphql-mesh/store@0.1.0
  - @graphql-mesh/utils@0.13.0
  - @graphql-mesh/runtime@0.17.1

## 0.30.2

### Patch Changes

- Updated dependencies [01cf89298]
  - @graphql-mesh/config@0.17.0
  - @graphql-mesh/runtime@0.17.0

## 0.30.1

### Patch Changes

- Updated dependencies [bdb58dfec]
  - @graphql-mesh/utils@0.12.0
  - @graphql-mesh/config@0.16.6
  - @graphql-mesh/runtime@0.16.6

## 0.30.0

### Minor Changes

- d27f36029: Add support to require local modules as an addition to installed packages

## 0.29.14

### Patch Changes

- b9036c51b: fix(serve): better error handling
- 4d96aa9b5: fix(cli): fix duplicate methods in incontext sdk typings

## 0.29.13

### Patch Changes

- ee86d8fa7: fix(serve): do not throw if stack is undefined

## 0.29.12

### Patch Changes

- Updated dependencies [7d0e33660]
  - @graphql-mesh/utils@0.11.4
  - @graphql-mesh/config@0.16.5
  - @graphql-mesh/runtime@0.16.5

## 0.29.11

### Patch Changes

- @graphql-mesh/config@0.16.4
- @graphql-mesh/runtime@0.16.4

## 0.29.10

### Patch Changes

- Updated dependencies [3c4c51100]
  - @graphql-mesh/runtime@0.16.3
  - @graphql-mesh/utils@0.11.3
  - @graphql-mesh/config@0.16.3

## 0.29.9

### Patch Changes

- e6acdbd7d: enhance(runtime): do not compose unnecessary resolvers
- Updated dependencies [e6acdbd7d]
  - @graphql-mesh/config@0.16.2
  - @graphql-mesh/runtime@0.16.2
  - @graphql-mesh/utils@0.11.2

## 0.29.8

### Patch Changes

- Updated dependencies [69c89666d]
  - @graphql-mesh/utils@0.11.1
  - @graphql-mesh/config@0.16.1
  - @graphql-mesh/runtime@0.16.1

## 0.29.7

### Patch Changes

- Updated dependencies [214b7a23c]
  - @graphql-mesh/config@0.16.0
  - @graphql-mesh/runtime@0.16.0

## 0.29.6

### Patch Changes

- Updated dependencies [1f4655ee6]
  - @graphql-mesh/runtime@0.15.0
  - @graphql-mesh/config@0.15.7

## 0.29.5

### Patch Changes

- @graphql-mesh/config@0.15.6
- @graphql-mesh/runtime@0.14.1

## 0.29.4

### Patch Changes

- 28f80c0a7: fix(serve): fix subscriptions

## 0.29.3

### Patch Changes

- Updated dependencies [1caa8ffd3]
  - @graphql-mesh/runtime@0.14.0
  - @graphql-mesh/utils@0.11.0
  - @graphql-mesh/config@0.15.5

## 0.29.2

### Patch Changes

- @graphql-mesh/config@0.15.4
- @graphql-mesh/runtime@0.13.4

## 0.29.1

### Patch Changes

- 1c8b460d1: fix(serve) fix browser flag

## 0.29.0

### Minor Changes

- 346fe9c61: Performance improvements and OData fixes

### Patch Changes

- Updated dependencies [346fe9c61]
- Updated dependencies [f89497389]
  - @graphql-mesh/utils@0.10.0
  - @graphql-mesh/runtime@0.13.3
  - @graphql-mesh/config@0.15.3

## 0.28.0

### Minor Changes

- 4b57f7496: feat(serve): ability to configure opening browser window feature

### Patch Changes

- @graphql-mesh/config@0.15.2
- @graphql-mesh/runtime@0.13.2

## 0.27.2

### Patch Changes

- e7c3de4ae: fix(cli): use baseDir for path defined in config file

## 0.27.1

### Patch Changes

- b77148a04: fix(npm-publish): bump all versions to publish again
- Updated dependencies [b77148a04]
  - @graphql-mesh/config@0.15.1
  - @graphql-mesh/runtime@0.13.1
  - @graphql-mesh/utils@0.9.2

## 0.27.0

### Minor Changes

- 634a8a134: feat(config): introduce introspection cache

### Patch Changes

- d12c7d978: fix(utils): use mkdir before emit output
- Updated dependencies [634a8a134]
- Updated dependencies [2c3312f1a]
- Updated dependencies [d12c7d978]
  - @graphql-mesh/config@0.15.0
  - @graphql-mesh/runtime@0.13.0
  - @graphql-mesh/utils@0.9.1

## 0.26.2

### Patch Changes

- Updated dependencies [0b175305a]
  - @graphql-mesh/runtime@0.12.0
  - @graphql-mesh/config@0.14.3

## 0.26.1

### Patch Changes

- Updated dependencies [939f9beb5]
  - @graphql-mesh/config@0.14.2

## 0.26.0

### Minor Changes

- 7efbf045: Fix CLI usage of base-dir

  **Breaking changes** This is technically just a bug fix, but it corrects a behaviour that will
  break if you relied on it. When using CLI commands with the `--dir` option, those commands were
  using your given `--dir` as the base directory.

  Now CLI commands always use the Current Working Directory (CWD) as the base directory and so the
  given `--dir` is used to only get the Mesh Config file and process any local file eventually
  defined in the Config.

- 191a663a: feat(cli): return server and express app from serveMesh

### Patch Changes

- Updated dependencies [191a663a]
  - @graphql-mesh/config@0.14.1
  - @graphql-mesh/runtime@0.11.9

## 0.25.3

### Patch Changes

- Updated dependencies [b9ca0c30]
  - @graphql-mesh/config@0.14.0
  - @graphql-mesh/utils@0.9.0
  - @graphql-mesh/runtime@0.11.8

## 0.25.2

### Patch Changes

- cf58cd5c: enhance(serve): improve logging
- Updated dependencies [cf58cd5c]
  - @graphql-mesh/runtime@0.11.7
  - @graphql-mesh/config@0.13.7

## 0.25.1

### Patch Changes

- Updated dependencies [ec89a923]
- Updated dependencies [ec89a923]
  - @graphql-mesh/utils@0.8.8
  - @graphql-mesh/runtime@0.11.6
  - @graphql-mesh/config@0.13.6

## 0.25.0

### Minor Changes

- b52859c6: enhance(serve): run custom handlers before anything else

## 0.24.1

### Patch Changes

- @graphql-mesh/config@0.13.5
- @graphql-mesh/runtime@0.11.5

## 0.24.0

### Minor Changes

- 76051dd7: feat(serve): ability to change GraphQL endpoint path

### Patch Changes

- @graphql-mesh/config@0.13.4
- @graphql-mesh/runtime@0.11.4

## 0.23.4

### Patch Changes

- @graphql-mesh/config@0.13.3
- @graphql-mesh/runtime@0.11.3

## 0.23.3

### Patch Changes

- @graphql-mesh/config@0.13.2
- @graphql-mesh/runtime@0.11.2

## 0.23.2

### Patch Changes

- @graphql-mesh/config@0.13.1
- @graphql-mesh/runtime@0.11.1

## 0.23.1

### Patch Changes

- f9985ac8: fix(serve): ignore if xdg-open not available

## 0.23.0

### Minor Changes

- 77327988: feat(runtime): Live Queries Support

### Patch Changes

- Updated dependencies [77327988]
  - @graphql-mesh/config@0.13.0
  - @graphql-mesh/runtime@0.11.0

## 0.22.1

### Patch Changes

- @graphql-mesh/config@0.12.6
- @graphql-mesh/runtime@0.10.26

## 0.22.0

### Minor Changes

- 970c43e2: feat(serve): better error handling, progress bar etc

### Patch Changes

- 2cfa421a: fix(serve): better error handling for schema generation errors

## 0.21.0

### Minor Changes

- ea3a183b: Added health checks /healthcheck /readiness

## 0.20.2

### Patch Changes

- @graphql-mesh/config@0.12.5
- @graphql-mesh/runtime@0.10.25

## 0.20.1

### Patch Changes

- @graphql-mesh/config@0.12.4
- @graphql-mesh/runtime@0.10.24

## 0.20.0

### Minor Changes

- a02d86c3: feat(serve): add HTTPS support
- a02d86c3: feat(serve): use GraphQL Helix's version of GraphiQL for playground
- a02d86c3: feat(serve): ability to change binding hostname

### Patch Changes

- a02d86c3: fix(runtime): patch graphql-compose schemas to support @defer and @stream
- Updated dependencies [a02d86c3]
  - @graphql-mesh/runtime@0.10.23
  - @graphql-mesh/config@0.12.3

## 0.19.2

### Patch Changes

- Updated dependencies [69d2198d]
  - @graphql-mesh/utils@0.8.7
  - @graphql-mesh/config@0.12.2
  - @graphql-mesh/runtime@0.10.22

## 0.19.1

### Patch Changes

- Updated dependencies [bf6c517d]
  - @graphql-mesh/runtime@0.10.21
  - @graphql-mesh/config@0.12.1

## 0.19.0

### Minor Changes

- 63e12ef3: Better config validations, allow to set --dir in cli for base path

### Patch Changes

- Updated dependencies [63e12ef3]
  - @graphql-mesh/config@0.12.0

## 0.18.0

### Minor Changes

- 8e8848e1: feat(serve): ability to change maxRequestBodySize

### Patch Changes

- @graphql-mesh/config@0.11.20
- @graphql-mesh/runtime@0.10.20

## 0.17.1

### Patch Changes

- Updated dependencies [7e970f09]
  - @graphql-mesh/utils@0.8.6
  - @graphql-mesh/config@0.11.19
  - @graphql-mesh/runtime@0.10.19

## 0.17.0

### Minor Changes

- e8994875: feat(serve): ability to change maxFileSize and maxFiles for graphql-upload

### Patch Changes

- @graphql-mesh/config@0.11.18
- @graphql-mesh/runtime@0.10.18

## 0.16.3

### Patch Changes

- Updated dependencies [8d345721]
  - @graphql-mesh/utils@0.8.5
  - @graphql-mesh/config@0.11.17
  - @graphql-mesh/runtime@0.10.17

## 0.16.2

### Patch Changes

- c767df01: fix(fs): fix fs handling issues for non Node environments
- b3d7ecbf: chore(deps): replace fs-extra with native fs
- Updated dependencies [c767df01]
- Updated dependencies [b3d7ecbf]
  - @graphql-mesh/runtime@0.10.16
  - @graphql-mesh/utils@0.8.4
  - @graphql-mesh/config@0.11.16

## 0.16.1

### Patch Changes

- @graphql-mesh/config@0.11.15
- @graphql-mesh/runtime@0.10.15

## 0.16.0

### Minor Changes

- c1de3e43: feat(cli): add `playground` option to serve configuration

### Patch Changes

- @graphql-mesh/config@0.11.14
- @graphql-mesh/runtime@0.10.14

## 0.15.7

### Patch Changes

- @graphql-mesh/config@0.11.13
- @graphql-mesh/runtime@0.10.13

## 0.15.6

### Patch Changes

- @graphql-mesh/config@0.11.12
- @graphql-mesh/runtime@0.10.12

## 0.15.5

### Patch Changes

- Updated dependencies [08c2966e]
- Updated dependencies [08c2966e]
  - @graphql-mesh/utils@0.8.3
  - @graphql-mesh/config@0.11.11
  - @graphql-mesh/runtime@0.10.11

## 0.15.4

### Patch Changes

- 0b08b2a6: fix(generate-sdk): fix mismatch TS definitions for scalars

## 0.15.3

### Patch Changes

- @graphql-mesh/config@0.11.10
- @graphql-mesh/runtime@0.10.10

## 0.15.2

### Patch Changes

- @graphql-mesh/config@0.11.9
- @graphql-mesh/runtime@0.10.9

## 0.15.1

### Patch Changes

- a7dcd2d9: fix(cli): fix enum values mismatch in generated sdk

## 0.15.0

### Minor Changes

- bccbb9ca: feat(cli): export serve command

## 0.14.1

### Patch Changes

- Updated dependencies [c85a54eb]
  - @graphql-mesh/utils@0.8.2
  - @graphql-mesh/config@0.11.8
  - @graphql-mesh/runtime@0.10.8

## 0.14.0

### Minor Changes

- 1ba078b8: Added a new cli command for printing the static mesh schema to a file

### Patch Changes

- 438b5250: feat(cli): rename schema dump command
  - @graphql-mesh/config@0.11.7
  - @graphql-mesh/runtime@0.10.7

## 0.13.0

### Minor Changes

- c8389f64: feat(generate-sdk): add flattenTypes option to generate sdk smaller

## 0.12.6

### Patch Changes

- @graphql-mesh/config@0.11.6
- @graphql-mesh/runtime@0.10.6

## 0.12.5

### Patch Changes

- Updated dependencies [0129bebb]
  - @graphql-mesh/config@0.11.5
  - @graphql-mesh/runtime@0.10.5

## 0.12.4

### Patch Changes

- @graphql-mesh/config@0.11.4
- @graphql-mesh/runtime@0.10.4

## 0.12.3

### Patch Changes

- Updated dependencies [c064e3a8]
  - @graphql-mesh/utils@0.8.1
  - @graphql-mesh/config@0.11.3
  - @graphql-mesh/runtime@0.10.3

## 0.12.2

### Patch Changes

- 1f0b2f1f: enhance(cli): improve error messages
- Updated dependencies [1f0b2f1f]
  - @graphql-mesh/runtime@0.10.2
  - @graphql-mesh/config@0.11.2

## 0.12.1

### Patch Changes

- @graphql-mesh/config@0.11.1
- @graphql-mesh/runtime@0.10.1

## 0.12.0

### Minor Changes

- 2d14fcc3: bump graphql-tools to v7
- 2d14fcc3: feat(graphql): use graphql-ws instead of subscriptions-transport-ws

### Patch Changes

- Updated dependencies [2d14fcc3]
  - @graphql-mesh/config@0.11.0
  - @graphql-mesh/runtime@0.10.0
  - @graphql-mesh/utils@0.8.0

## 0.11.14

### Patch Changes

- Updated dependencies [bf3e1d3a]
  - @graphql-mesh/config@0.10.19

## 0.11.13

### Patch Changes

- 5df99891: Fix generated code IsTypeOfResolverFn type arguments
- Updated dependencies [c9a272f7]
  - @graphql-mesh/runtime@0.9.0
  - @graphql-mesh/config@0.10.18

## 0.11.12

### Patch Changes

- Updated dependencies [c1b073de]
  - @graphql-mesh/runtime@0.8.0
  - @graphql-mesh/utils@0.7.0
  - @graphql-mesh/config@0.10.17

## 0.11.11

### Patch Changes

- @graphql-mesh/config@0.10.16
- @graphql-mesh/runtime@0.7.15

## 0.11.10

### Patch Changes

- @graphql-mesh/config@0.10.15
- @graphql-mesh/runtime@0.7.14

## 0.11.9

### Patch Changes

- @graphql-mesh/config@0.10.14
- @graphql-mesh/runtime@0.7.13

## 0.11.8

### Patch Changes

- 0ae7b154: fix(cli): generate typescript definitions properly

## 0.11.7

### Patch Changes

- @graphql-mesh/config@0.10.13
- @graphql-mesh/runtime@0.7.12

## 0.11.6

### Patch Changes

- @graphql-mesh/config@0.10.12

## 0.11.5

### Patch Changes

- @graphql-mesh/config@0.10.11
- @graphql-mesh/runtime@0.7.11

## 0.11.4

### Patch Changes

- @graphql-mesh/config@0.10.10
- @graphql-mesh/runtime@0.7.10

## 0.11.3

### Patch Changes

- @graphql-mesh/config@0.10.9
- @graphql-mesh/runtime@0.7.9

## 0.11.2

### Patch Changes

- Updated dependencies [f6dae19b]
  - @graphql-mesh/runtime@0.7.8
  - @graphql-mesh/config@0.10.8

## 0.11.1

### Patch Changes

- Updated dependencies [bd26407b]
  - @graphql-mesh/runtime@0.7.7
  - @graphql-mesh/config@0.10.7

## 0.11.0

### Minor Changes

- e500313b: feat(odata): add Duration scalar for Edm.Duration type

### Patch Changes

- @graphql-mesh/config@0.10.6
- @graphql-mesh/runtime@0.7.6

## 0.10.0

### Minor Changes

- b50a68e3: feat(serve): support cookies and static file serving

### Patch Changes

- @graphql-mesh/config@0.10.5
- @graphql-mesh/runtime@0.7.5

## 0.9.6

### Patch Changes

- 3b658014: fix(server): pass correct configuration
- Updated dependencies [9a7a55c4]
- Updated dependencies [3b658014]
  - @graphql-mesh/utils@0.6.0
  - @graphql-mesh/runtime@0.7.4
  - @graphql-mesh/config@0.10.4

## 0.9.5

### Patch Changes

- c4317b4e: enhance(serve): respect PORT env variable

## 0.9.4

### Patch Changes

- a3b42cfd: fix(runtime): handle transforms correctly for single source
- Updated dependencies [a3b42cfd]
  - @graphql-mesh/config@0.10.3
  - @graphql-mesh/runtime@0.7.3
  - @graphql-mesh/utils@0.5.4

## 0.9.3

### Patch Changes

- Updated dependencies [6d624576]
  - @graphql-mesh/config@0.10.2
  - @graphql-mesh/runtime@0.7.2

## 0.9.2

### Patch Changes

- Updated dependencies [405cec23]
  - @graphql-mesh/config@0.10.1
  - @graphql-mesh/runtime@0.7.1

## 0.9.1

### Patch Changes

- cfae8d4d: fix(serve): fix handlers error

## 0.9.0

### Minor Changes

- 48d89de2: feat(runtime): replace hooks with pubsub logic

### Patch Changes

- Updated dependencies [48d89de2]
- Updated dependencies [2e7d4fb0]
- Updated dependencies [48d89de2]
  - @graphql-mesh/config@0.10.0
  - @graphql-mesh/runtime@0.7.0

## 0.8.4

### Patch Changes

- Updated dependencies [79adf4b6]
  - @graphql-mesh/config@0.9.0
  - @graphql-mesh/runtime@0.6.5

## 0.8.3

### Patch Changes

- 89e1e028: fix(serve): allow string as port value
  - @graphql-mesh/config@0.8.4
  - @graphql-mesh/runtime@0.6.4

## 0.8.2

### Patch Changes

- @graphql-mesh/config@0.8.3
- @graphql-mesh/runtime@0.6.3

## 0.8.1

### Patch Changes

- 9900d2fa: fix(cli-serve): show whole error stack trace
- Updated dependencies [9900d2fa]
  - @graphql-mesh/runtime@0.6.2
  - @graphql-mesh/config@0.8.2

## 0.8.0

### Minor Changes

- c8d9695e: feat(cli): support --require flag to load dotenv etc

### Patch Changes

- @graphql-mesh/config@0.8.1
- @graphql-mesh/runtime@0.6.1

## 0.7.1

### Patch Changes

- Updated dependencies [6aef18be]
- Updated dependencies [6aef18be]
  - @graphql-mesh/runtime@0.6.0
  - @graphql-mesh/config@0.8.0

## 0.7.0

### Minor Changes

- f8c8d549: fix(cli): update scalars map for generated sdk and types

## 0.6.0

### Minor Changes

- a789c312: feat(stitching): use batch execution

### Patch Changes

- Updated dependencies [a789c312]
  - @graphql-mesh/config@0.7.0
  - @graphql-mesh/runtime@0.5.0

## 0.5.0

### Minor Changes

- 718e7a16: fix(runtime): fix browser support

### Patch Changes

- Updated dependencies [718e7a16]
  - @graphql-mesh/config@0.6.0
  - @graphql-mesh/runtime@0.4.0

## 0.4.0

### Minor Changes

- a76d74bb: feat(config): able to configure serve command in mesh config file

### Patch Changes

- 5067ac73: fix(serve): fix typo
- Updated dependencies [a76d74bb]
  - @graphql-mesh/config@0.5.0
  - @graphql-mesh/runtime@0.3.2

## 0.3.2

### Patch Changes

- Updated dependencies [dde7878b]
  - @graphql-mesh/runtime@0.3.1
  - @graphql-mesh/config@0.4.1

## 0.3.1

### Patch Changes

- 8ccf1eac: export generateSdk function

## 0.3.0

### Minor Changes

- 705c4626: introduce an independent config package

### Patch Changes

- Updated dependencies [705c4626]
  - @graphql-mesh/config@0.4.0
  - @graphql-mesh/runtime@0.3.0

## 0.2.19

### Patch Changes

- @graphql-mesh/runtime@0.2.19

## 0.2.18

### Patch Changes

- Updated dependencies [f650cd2f]
  - @graphql-mesh/runtime@0.2.18

## 0.2.17

### Patch Changes

- Updated dependencies [3c131332]
  - @graphql-mesh/runtime@0.2.17

## 0.2.16

### Patch Changes

- Updated dependencies [16ab2aa5]
  - @graphql-mesh/runtime@0.2.16
