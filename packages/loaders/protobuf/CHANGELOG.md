# @omnigraph/grpc

## 0.4.3

### Patch Changes

#### Republish under the `latest` npm tag

[#10328](https://github.com/ardatan/graphql-mesh/pull/10328) · [`e341261`](https://github.com/ardatan/graphql-mesh/commit/e341261a5c127bdb9b0ba0678200f40ef3fa4de2) · Thanks [@ardatan](https://github.com/ardatan)

The previous version was published under the `alpha` tag only, so `latest` still pointed to the
version before it. Its contents were correct. This release makes the same code available under
`latest`.

#### Updated dependencies

[`e341261`](https://github.com/ardatan/graphql-mesh/commit/e341261a5c127bdb9b0ba0678200f40ef3fa4de2)

- `@graphql-mesh/transport-common@2.0.9`

## 0.4.2

### Patch Changes

#### dependencies updates:

[#10309](https://github.com/ardatan/graphql-mesh/pull/10309) · [`5ec47bd`](https://github.com/ardatan/graphql-mesh/commit/5ec47bdc8e0cafdfa753c60969f0101da361df7d) · Thanks [@dependabot](https://github.com/apps/dependabot)

- Updated dependency [`@graphql-tools/load-files@^8.0.11` ↗︎](https://www.npmjs.com/package/@graphql-tools/load-files/v/8.0.11) (from `^8.0.10`, in `dependencies`)

#### Updated dependencies

[`5ec47bd`](https://github.com/ardatan/graphql-mesh/commit/5ec47bdc8e0cafdfa753c60969f0101da361df7d)

- `@graphql-mesh/transport-common@2.0.8`

## 0.4.1

### Patch Changes

#### dependencies updates:

[#10281](https://github.com/ardatan/graphql-mesh/pull/10281) ·
[`703c714`](https://github.com/ardatan/graphql-mesh/commit/703c714c3ce05098616867e2df9591e511b0dc40)
· Thanks [@dependabot](https://github.com/apps/dependabot)

- Updated dependency
  [`@graphql-tools/utils@^13.2.4` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/13.2.4)
  (from `^13.2.3`, in `dependencies`)

#### Updated dependencies

[`703c714`](https://github.com/ardatan/graphql-mesh/commit/703c714c3ce05098616867e2df9591e511b0dc40)
·
[`703c714`](https://github.com/ardatan/graphql-mesh/commit/703c714c3ce05098616867e2df9591e511b0dc40)
·
[`703c714`](https://github.com/ardatan/graphql-mesh/commit/703c714c3ce05098616867e2df9591e511b0dc40)
·
[`4eb1af6`](https://github.com/ardatan/graphql-mesh/commit/4eb1af64512dcdb8cd52376d73a9809ea4c1a20d)

- `@graphql-mesh/cross-helpers@0.4.20`
- `@graphql-mesh/transport-common@2.0.7`
- `@graphql-mesh/utils@0.108.7`
- `@graphql-mesh/string-interpolation@0.6.5`

## 0.4.0

### Minor Changes

- [#10068](https://github.com/ardatan/graphql-mesh/pull/10068)
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f)
  Thanks [@ardatan](https://github.com/ardatan)! - Federation compose and stitch features:
  @cacheTag, @fromContext, @lookup, and federation-ready loaders

  ### Why

  Mesh Compose and the stitch backbone needed first-class support for newer Federation directives
  and loader SDL that is registry-ready without a second invent-imports pass.

  ### What changed
  - @cacheTag (Federation v2.12 through v2.14 imports) is accepted in Mesh Compose, validated, and
    propagated to the supergraph as @join__directive plus the cacheTag @link.
    @graphql-mesh/plugin-response-cache and Redis / Upstash Redis caches honor the resulting tags.
  - Federation @context / @fromContext (join v0.5 contextArguments) work on the stitch backbone:
    hidden subgraph arguments are reconstructed, entity hops group by context tuples, and contextual
    arguments stay off the public API schema.
  - Compose semantic conventions prefer Federation Spec draft @lookup / @is / @internal on
    Query-reachable single-argument entity entry fields that return one object. List/batch and
    multi-argument hops keep Mesh @merge. Runtime still accepts hand-authored @merge and synthesizes
    stitching hop config from @lookup / @is.
  - Loaders stamp Mesh @link + @composeDirective via importMeshDirectives in @graphql-mesh/utils so
    subgraphs are federation-ready at load time. Hand-written SDL gets a first-class Compose entry
    point.
  - Federation transform config keys parse as Spec Schema Coordinates (Type or Type.field) via
    parseSchemaCoordinate.

  ### Migration

  ```graphql
  extend schema
    @link(url: "https://specs.apollo.dev/federation/v2.12", import: ["@key", "@cacheTag"])

  type Query {
    product(id: ID!): Product @cacheTag(format: "product-{$args.id}")
  }
  ```

  Import @lookup / @is where entry fields match the draft rules; keep @merge for batch and
  multi-argument hops. Prefer Spec coordinates (Query.fooById) in Federation transform config keys.

- [#9745](https://github.com/ardatan/graphql-mesh/pull/9745)
  [`080bc57`](https://github.com/ardatan/graphql-mesh/commit/080bc575d7f964fb219a797f903e77783f90966d)
  Thanks [@ardatan](https://github.com/ardatan)! - Align Mesh with Node 22, GraphQL 16/17, Hive
  logger/pubsub, and disposable teardown

  ### Why

  Mesh still had its own logging, pubsub, and teardown model next to Yoga 6 / Hive Gateway: Mesh
  DefaultLogger and Mesh PubSub re-exports beside @graphql-hive/logger and @graphql-hive/pubsub;
  shutdown via pubsub.publish('destroy') that was easy to miss and leaked pools/clients/timers; Node
  18/20 engines and loose graphql peers that drift from Yoga 6.

  ### What changed
  - Node.js engines require >=22.18.0 (18/20 dropped).
  - graphql peer is ^16.0.0 || ^17.0.0.
  - Logging: Mesh Logger / DefaultLogger removed. Use @graphql-hive/logger. Prefer context.log on
    the request path. Remaining option fields rename logger to log.
  - PubSub: Mesh PubSub re-exports removed. Use @graphql-hive/pubsub. The destroy pubsub lifecycle
    event is removed; tear down with the disposable stack / mesh.destroy() instead of
    pubsub.publish('destroy').
  - Lifecycle: getMesh owns an AsyncDisposableStack and calls disposables.use(...) on disposable
    cache/handler/transform/plugin/pubsub instances. Components implement [DisposableSymbols]
    instead of destroy-pubsub subscribers.
  - Promises: import handleMaybePromise / fakePromise / fakeRejectPromise / Promise.withResolvers
    from @whatwg-node/promise-helpers (no Mesh re-exports).
  - compose-cli and migrate-config-cli take a major bump (already >=1.0.0). plugin-operation-headers
    takes a major bump. Other listed packages take a minor bump (0.x breaking).

  Package-specific notes:
  - Caches (inmemory-lru, localforage, redis, upstash-redis): remove constructor pubsub used for
    destroy cleanup; dispose the cache via [DisposableSymbols] instead. Redis uses log for
    connection/IAM logs.
  - Runtime: destroy / deferDispose dispose the owned stack instead of publishing destroy; register
    disposable handlers, transforms, plugins, cache, and pubsub with disposables.use(...).
  - Config: resolveCache no longer passes pubsub or store; resolveCustomFetch no longer takes an
    unused cache argument.
  - Types / utils: remove Mesh Logger, DefaultLogger, and Mesh PubSub types/re-exports; rename
    remaining option field logger to log; wrapFetchWithHooks no longer takes a default logger
    argument.
  - CLI: generated serve/SDK artifacts import AsyncDisposableStack and fakePromise /
    fakeRejectPromise; serve/polling shutdown may fire-and-forget destroy() where a hanging await
    was unnecessary.
  - Handlers (grpc, mongoose, mysql, neo4j, postgraphile): tear down channels/pools/drivers via
    [DisposableSymbols] and getMesh registers them with disposables.use(handler).
  - Plugins: Hive drops the unused Mesh pubsub option and extra dispose wrapper; HTTP cache uses
    context.log (no plugin log option); live-query removes required log option; New Relic is Yoga 6
    shaped with optional options.log for init diagnostics; StatsD implements asyncDispose.
  - Transforms: filter-schema and fusion-composition reject ambiguous type-only globs like !User
    (use Type.!User); cache-transform waiters use Promise.withResolvers; rate-limit clears timers
    via dispose.
  - Transports: protobuf/gRPC helpers dispose channels; neo4j closes the driver via asyncDispose;
    thrift async request path throws instead of return Promise.reject(...).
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
  filters: ['!User']
  # After
  filters: ['Type.!User']
  ```

- [#9837](https://github.com/ardatan/graphql-mesh/pull/9837)
  [`bb7fdc4`](https://github.com/ardatan/graphql-mesh/commit/bb7fdc4d4a9dbd188dbb4e0b0a3d42e8b575288b)
  Thanks [@ardatan](https://github.com/ardatan)! - gRPC author/loader/transport surface replaced by
  a generic protobuf RPC stack

  ### Why

  Hand-written and generated SDL should describe protobuf RPCs without opaque roots /
  FileDescriptorSet bags on @transport. One transport kind covers gRPC dial today and HTTP unary via
  http(s):// locations, matching other Mesh typed-RPC surfaces.

  ### What changed
  - Omnigraph protobuf loader and @graphql-mesh/transport-protobuf use @protobuf__rpc with typed
    args / selection mapping strings (field id + protobuf type).
  - @protobuf__rpc requires method: String! and selection: String! (loader SDL and transport reject
    missing or empty values).
  - Subgraph _entities / entity: true resolveReference dispatch is wired for protobuf RPC subgraphs.
  - Legacy gRPC-only author surfaces that embedded descriptors on @transport are removed (0.x
    breaking).

  ### Migration

  ```graphql
  # After: package-qualified method + selection mapping
  type Query {
    getUser(id: ID!): User
      @protobuf__rpc(
        method: "users.Users/GetUser"
        selection: "1: id
  2: name"
      )
  }
  ```

  Regenerate composed SDL after upgrading. Point @transport at kind protobuf with a gRPC or http(s)
  location as documented for the transport package.

### Patch Changes

- [#10017](https://github.com/ardatan/graphql-mesh/pull/10017)
  [`ba37943`](https://github.com/ardatan/graphql-mesh/commit/ba379435f3d5cf5fcaacde4ff97eccedf31806bd)
  Thanks [@ardatan](https://github.com/ardatan)! - Dependency updates consolidated for release

  ### Why

  Many packages had pending dependency bumps (tools utils, drivers, and related peers).
  Consolidating them into one changeset keeps the release notes readable.

  ### What changed

  Patch-level dependency updates across Mesh packages, GraphQL Tools packages used by Mesh,
  Omnigraph loaders, and json-machete. Notable entries include:
  - Broader @graphql-tools/utils / related bumps already listed in the prior consolidated dependency
    changeset
  - @graphql-mesh/cli: rimraf ^6.1.4, get-tsconfig ^4.14.6
  - @graphql-mesh/json-selection: add @graphql-tools/utils and graphql ^16 || ^17 peer
  - @graphql-mesh/migrate-config-cli: prettier ^3.10.2
  - @graphql-mesh/plugin-rate-limit: add picomatch ^4.0.7
  - @graphql-mesh/transport-connect: remove unused @graphql-hive/pubsub; add @graphql-hive/signal
    ^3.0.0
  - Mongo packages: mongodb ^7.10.0
  - Neo4j packages: neo4j-driver ^6.3.2
  - @graphql-mesh/transport-sql: @dataplan/pg ^1.2.2

  ### Migration

  No consumer API migration. Install updated packages with the usual workspace upgrade.

- Updated dependencies
  [[`f52707b`](https://github.com/ardatan/graphql-mesh/commit/f52707b55a1f57c83d912de0aab15e9dd7d2d362),
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f),
  [`ba37943`](https://github.com/ardatan/graphql-mesh/commit/ba379435f3d5cf5fcaacde4ff97eccedf31806bd),
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f),
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f),
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f),
  [`080bc57`](https://github.com/ardatan/graphql-mesh/commit/080bc575d7f964fb219a797f903e77783f90966d),
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f),
  [`bb7fdc4`](https://github.com/ardatan/graphql-mesh/commit/bb7fdc4d4a9dbd188dbb4e0b0a3d42e8b575288b),
  [`a584bb7`](https://github.com/ardatan/graphql-mesh/commit/a584bb722b482e0cf71f2ef35f6c6c03166724d1),
  [`aed4169`](https://github.com/ardatan/graphql-mesh/commit/aed4169cbb9bcef41f4fbb17ecbc2530aa3ba6cc),
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f),
  [`a86eacb`](https://github.com/ardatan/graphql-mesh/commit/a86eacb12e47e8d343a771d5d27fbcb452070ca1)]:
  - @graphql-mesh/utils@0.108.0
  - @graphql-mesh/string-interpolation@0.6.0
  - @graphql-mesh/cross-helpers@0.4.19
  - @graphql-mesh/transport-common@2.0.1

## 0.3.2

### Patch Changes

- [#9682](https://github.com/ardatan/graphql-mesh/pull/9682)
  [`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^12.0.4` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/12.0.4)
    (from `^12.0.3`, in `dependencies`)
- Updated dependencies
  [[`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248)]:
  - @graphql-mesh/cross-helpers@0.4.18

## 0.3.1

### Patch Changes

- [#9672](https://github.com/ardatan/graphql-mesh/pull/9672)
  [`8e55954`](https://github.com/ardatan/graphql-mesh/commit/8e559541eaa17d115fdd1bd18f94c009c07a0030)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@grpc/grpc-js@^1.14.5` ↗︎](https://www.npmjs.com/package/@grpc/grpc-js/v/1.14.5) (from
    `^1.14.4`, in `dependencies`)

- [#9678](https://github.com/ardatan/graphql-mesh/pull/9678)
  [`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^12.0.3` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/12.0.3)
    (from `^11.2.2`, in `dependencies`)
- Updated dependencies
  [[`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c)]:
  - @graphql-mesh/cross-helpers@0.4.17

## 0.3.0

### Minor Changes

- [#9650](https://github.com/ardatan/graphql-mesh/pull/9650)
  [`c7f0f3f`](https://github.com/ardatan/graphql-mesh/commit/c7f0f3f264a2f50d2b949b1bff2c8af44b38465d)
  Thanks [@ardatan](https://github.com/ardatan)! - gRPC: pass `channelOptions` through to the gRPC
  client

  Use this for message size limits, keepalive, and other
  [channel args](https://grpc.github.io/grpc/core/group__grpc__arg__keys.html). Options are stored
  as entries so dotted keys like `grpc.max_receive_message_length` stay GraphQL-safe in the composed
  schema.

  ```ts
  import { defineConfig } from '@graphql-mesh/compose-cli'
  import loadGrpcSubgraph from '@omnigraph/grpc'

  export const composeConfig = defineConfig({
    subgraphs: [
      {
        sourceHandler: loadGrpcSubgraph('MyGrpcApi', {
          endpoint: 'localhost:50051',
          channelOptions: {
            'grpc.max_receive_message_length': 10_000_000,
            'grpc.keepalive_time_ms': 10_000,
            'grpc.keepalive_timeout_ms': 5_000,
            'grpc.keepalive_permit_without_calls': 1
          }
        })
      }
    ]
  })
  ```

  Legacy Mesh:

  ```yaml
  sources:
    - name: MyGrpcApi
      handler:
        grpc:
          endpoint: localhost:50051
          channelOptions:
            grpc.max_receive_message_length: 10000000
            grpc.keepalive_time_ms: 10000
  ```

- [#9650](https://github.com/ardatan/graphql-mesh/pull/9650)
  [`c7f0f3f`](https://github.com/ardatan/graphql-mesh/commit/c7f0f3f264a2f50d2b949b1bff2c8af44b38465d)
  Thanks [@ardatan](https://github.com/ardatan)! - gRPC: add `reflectionMetadata` for
  server-reflection requests

  Send routing / auth metadata only when loading the schema via gRPC reflection (no `source`).
  Runtime RPC metadata remains `metaData`; HTTP headers for a remote `.graphql` SDL remain
  `schemaHeaders`.

  ```ts
  import { defineConfig } from '@graphql-mesh/compose-cli'
  import loadGrpcSubgraph from '@omnigraph/grpc'

  export const composeConfig = defineConfig({
    subgraphs: [
      {
        sourceHandler: loadGrpcSubgraph('MyGrpcApi', {
          endpoint: 'localhost:50051',
          // No `source` → schema loaded via reflection
          reflectionMetadata: {
            'grpc-service': 'proto.MyGrpcService',
            authorization: 'Bearer {env.REFLECTION_TOKEN}'
          }
        })
      }
    ]
  })
  ```

  Legacy Mesh:

  ```yaml
  sources:
    - name: MyGrpcApi
      handler:
        grpc:
          endpoint: localhost:50051
          reflectionMetadata:
            grpc-service: proto.MyGrpcService
            authorization: 'Bearer {env.REFLECTION_TOKEN}'
  ```

- [#9650](https://github.com/ardatan/graphql-mesh/pull/9650)
  [`c7f0f3f`](https://github.com/ardatan/graphql-mesh/commit/c7f0f3f264a2f50d2b949b1bff2c8af44b38465d)
  Thanks [@ardatan](https://github.com/ardatan)! - gRPC: apply `requestTimeout` as a real per-call
  deadline

  Previously `requestTimeout` was not enforced as a gRPC deadline, so a hung upstream could leave
  the GraphQL request waiting indefinitely. It is now set on each call via `CallOptions.deadline`
  (`Date.now() + requestTimeout`).

  ```ts
  import { defineConfig } from '@graphql-mesh/compose-cli'
  import loadGrpcSubgraph from '@omnigraph/grpc'

  export const composeConfig = defineConfig({
    subgraphs: [
      {
        sourceHandler: loadGrpcSubgraph('MyGrpcApi', {
          endpoint: 'localhost:50051',
          // Fail the call if the server does not respond within 5s
          requestTimeout: 5000
        })
      }
    ]
  })
  ```

  Legacy Mesh:

  ```yaml
  sources:
    - name: MyGrpcApi
      handler:
        grpc:
          endpoint: localhost:50051
          requestTimeout: 5000
  ```

### Patch Changes

- [#9650](https://github.com/ardatan/graphql-mesh/pull/9650)
  [`c7f0f3f`](https://github.com/ardatan/graphql-mesh/commit/c7f0f3f264a2f50d2b949b1bff2c8af44b38465d)
  Thanks [@ardatan](https://github.com/ardatan)! - gRPC: treat missing or empty `source` as
  reflection

  Omitting `source`, setting it to `''`, or using `{ file: '' }` now correctly falls back to gRPC
  server reflection instead of failing to load a proto/descriptor.

  ```ts
  import { defineConfig } from '@graphql-mesh/compose-cli'
  import loadGrpcSubgraph from '@omnigraph/grpc'

  export const composeConfig = defineConfig({
    subgraphs: [
      {
        sourceHandler: loadGrpcSubgraph('MyGrpcApi', {
          endpoint: 'localhost:50051'
          // source omitted → reflection
        })
      }
    ]
  })
  ```

  Legacy Mesh (empty file path also reflects):

  ```yaml
  sources:
    - name: MyGrpcApi
      handler:
        grpc:
          endpoint: localhost:50051
          # source omitted or empty → reflection
  ```

## 0.2.28

### Patch Changes

- [#9611](https://github.com/ardatan/graphql-mesh/pull/9611)
  [`cb846cb`](https://github.com/ardatan/graphql-mesh/commit/cb846cb178c7c5b8f8600ad9f23d12cb5092701c)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-mesh/transport-common@^1.0.20` ↗︎](https://www.npmjs.com/package/@graphql-mesh/transport-common/v/1.0.20)
    (from `^1.0.19`, in `dependencies`)

## 0.2.27

### Patch Changes

- [#9586](https://github.com/ardatan/graphql-mesh/pull/9586)
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-mesh/transport-common@^1.0.19` ↗︎](https://www.npmjs.com/package/@graphql-mesh/transport-common/v/1.0.19)
    (from `^1.0.17`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@^11.2.2` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.2.2)
    (from `^11.2.0`, in `dependencies`)
- Updated dependencies
  [[`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08)]:
  - @graphql-mesh/cross-helpers@0.4.16

## 0.2.26

### Patch Changes

- [#9583](https://github.com/ardatan/graphql-mesh/pull/9583)
  [`478676c`](https://github.com/ardatan/graphql-mesh/commit/478676c5f97caad1b11bec1a4a0270cf76736623)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency [`protobufjs@^7.6.5` ↗︎](https://www.npmjs.com/package/protobufjs/v/7.6.5)
    (from `^7.6.3`, in `dependencies`)

- [#9583](https://github.com/ardatan/graphql-mesh/pull/9583)
  [`478676c`](https://github.com/ardatan/graphql-mesh/commit/478676c5f97caad1b11bec1a4a0270cf76736623)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency [`protobufjs@^7.6.5` ↗︎](https://www.npmjs.com/package/protobufjs/v/7.6.5)
    (from `^7.6.3`, in `dependencies`)

## 0.2.25

### Patch Changes

- [#9465](https://github.com/ardatan/graphql-mesh/pull/9465)
  [`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9)
  Thanks [@zcag](https://github.com/zcag)! - dependencies updates:
  - Updated dependency
    [`@graphql-mesh/string-interpolation@^0.5.17` ↗︎](https://www.npmjs.com/package/@graphql-mesh/string-interpolation/v/0.5.17)
    (from `^0.5.16`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@^11.1.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.1.1)
    (from `^11.1.0`, in `dependencies`)
  - Updated dependency
    [`@grpc/grpc-js@^1.14.4` ↗︎](https://www.npmjs.com/package/@grpc/grpc-js/v/1.14.4) (from
    `^1.14.3`, in `dependencies`)
  - Updated dependency [`protobufjs@^7.6.3` ↗︎](https://www.npmjs.com/package/protobufjs/v/7.6.3)
    (from `^8.0.2`, in `dependencies`)

- [#9525](https://github.com/ardatan/graphql-mesh/pull/9525)
  [`f0036d4`](https://github.com/ardatan/graphql-mesh/commit/f0036d45ebbb4bd9efe53a9e326a45ae676f9b29)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`protobufjs@^7.6.3` ↗︎](https://www.npmjs.com/package/protobufjs/v/7.6.3)
    (from `^7.5.8`, in `dependencies`)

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
    [`@graphql-mesh/transport-common@^1.0.17` ↗︎](https://www.npmjs.com/package/@graphql-mesh/transport-common/v/1.0.17)
    (from `^1.0.16`, in `dependencies`)
  - Updated dependency
    [`@graphql-tools/utils@^11.2.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.2.0)
    (from `^11.1.1`, in `dependencies`)
- Updated dependencies
  [[`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9),
  [`6282a71`](https://github.com/ardatan/graphql-mesh/commit/6282a71a56fe3d640e8d84f3459ad2ad7ab1edad),
  [`b28d9ec`](https://github.com/ardatan/graphql-mesh/commit/b28d9ec67ace89503fda762049b09111409b43bd),
  [`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9)]:
  - @graphql-mesh/cross-helpers@0.4.15
  - @graphql-mesh/string-interpolation@0.5.18

## 0.2.24

### Patch Changes

- [#9502](https://github.com/ardatan/graphql-mesh/pull/9502)
  [`679ee60`](https://github.com/ardatan/graphql-mesh/commit/679ee60c2b09f85655c9a58344e2544c5137c75a)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@grpc/grpc-js@^1.14.4` ↗︎](https://www.npmjs.com/package/@grpc/grpc-js/v/1.14.4) (from
    `^1.14.3`, in `dependencies`)

- [#9503](https://github.com/ardatan/graphql-mesh/pull/9503)
  [`69a8aac`](https://github.com/ardatan/graphql-mesh/commit/69a8aacd0566879cbd6fe806de3dfd43635f43d6)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`protobufjs@^7.5.8` ↗︎](https://www.npmjs.com/package/protobufjs/v/7.5.8)
    (from `^8.0.2`, in `dependencies`)
- Updated dependencies
  [[`06c0dee`](https://github.com/ardatan/graphql-mesh/commit/06c0deed78c53a092b423a8ca360515105127d10)]:
  - @graphql-mesh/string-interpolation@0.5.17

## 0.2.23

### Patch Changes

- [#9455](https://github.com/ardatan/graphql-mesh/pull/9455)
  [`b370a6e`](https://github.com/ardatan/graphql-mesh/commit/b370a6e58d0a2f9ae6cf73cec30bbcd73bd9b933)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`protobufjs@^8.0.2` ↗︎](https://www.npmjs.com/package/protobufjs/v/8.0.2)
    (from `^8.0.1`, in `dependencies`)

## 0.2.22

### Patch Changes

- [#9430](https://github.com/ardatan/graphql-mesh/pull/9430)
  [`8c7b764`](https://github.com/ardatan/graphql-mesh/commit/8c7b764dbd84356244f6e84dc36b7a3c1fc37a71)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-mesh/transport-common@^1.0.16` ↗︎](https://www.npmjs.com/package/@graphql-mesh/transport-common/v/1.0.16)
    (from `^1.0.15`, in `dependencies`)

- [#9446](https://github.com/ardatan/graphql-mesh/pull/9446)
  [`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^11.1.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.1.0)
    (from `^11.0.1`, in `dependencies`)
- Updated dependencies
  [[`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4)]:
  - @graphql-mesh/cross-helpers@0.4.14

## 0.2.21

### Patch Changes

- [#9406](https://github.com/ardatan/graphql-mesh/pull/9406)
  [`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^11.0.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.0.1)
    (from `^11.0.0`, in `dependencies`)
- Updated dependencies
  [[`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5)]:
  - @graphql-mesh/cross-helpers@0.4.13

## 0.2.20

### Patch Changes

- [#9396](https://github.com/ardatan/graphql-mesh/pull/9396)
  [`5904514`](https://github.com/ardatan/graphql-mesh/commit/5904514273b0d29fc4581bbddf082b392175640a)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`protobufjs@^8.0.1` ↗︎](https://www.npmjs.com/package/protobufjs/v/8.0.1)
    (from `^8.0.0`, in `dependencies`)

## 0.2.19

### Patch Changes

- Updated dependencies
  [[`94fbfbd`](https://github.com/ardatan/graphql-mesh/commit/94fbfbd41d56cfba3d11a7c3dc21b200a1f89069)]:
  - @graphql-mesh/string-interpolation@0.5.16

## 0.2.18

### Patch Changes

- Updated dependencies
  [[`339c32c`](https://github.com/ardatan/graphql-mesh/commit/339c32c44b5dfbc810c0cf3455b2ff068b5c5b00)]:
  - @graphql-mesh/string-interpolation@0.5.15

## 0.2.17

### Patch Changes

- Updated dependencies
  [[`3ad6a00`](https://github.com/ardatan/graphql-mesh/commit/3ad6a005a9daa1f93a4286dc3d240acd1059f53f)]:
  - @graphql-mesh/string-interpolation@0.5.14

## 0.2.16

### Patch Changes

- Updated dependencies
  [[`13af2ff`](https://github.com/ardatan/graphql-mesh/commit/13af2ff997cc63953ff50198d1851f8b7101c292)]:
  - @graphql-mesh/string-interpolation@0.5.13

## 0.2.15

### Patch Changes

- Updated dependencies
  [[`5d38d11`](https://github.com/ardatan/graphql-mesh/commit/5d38d11174172e27f3f0fd7588a83d481117d96c)]:
  - @graphql-mesh/string-interpolation@0.5.12

## 0.2.14

### Patch Changes

- [#9267](https://github.com/ardatan/graphql-mesh/pull/9267)
  [`0664ddb`](https://github.com/ardatan/graphql-mesh/commit/0664ddba78476e90f38560b55fcb88410cdfa72d)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-mesh/transport-common@^1.0.15` ↗︎](https://www.npmjs.com/package/@graphql-mesh/transport-common/v/1.0.15)
    (from `^1.0.14`, in `dependencies`)

## 0.2.13

### Patch Changes

- [#9182](https://github.com/ardatan/graphql-mesh/pull/9182)
  [`1474343`](https://github.com/ardatan/graphql-mesh/commit/1474343567f953c97493e2da48de4f27f0bd109c)
  Thanks [@ardatan](https://github.com/ardatan)! - Support characters that are invalid for GraphQL
  but valid for gRPC in metadata definitions.

  For example, hyphens (-) are not allowed in GraphQL field names, but they are commonly used in
  gRPC metadata keys. This change ensures that such characters are preserved when passing metadata
  from GraphQL Mesh to gRPC services.

  ```ts
  // mesh.config.ts
  import { defineConfig } from '@graphql-mesh/compose-cli'
  import { loadGrpcSubgraph } from '@omnigraph/grpc'

  export const composeConfig = defineConfig({
    subgraphs: [
      {
        sourceHandler: loadGrpcSubgraph('myService', {
          endpoint: 'localhost:50051',
          source: './service.proto',
          metaData: {
            'x-request-id': "{context.headers['x-request-id']}" // ← hyphen in key causes issue
          }
        })
      }
    ]
  })
  ```

## 0.2.12

### Patch Changes

- [#9153](https://github.com/ardatan/graphql-mesh/pull/9153)
  [`2410c44`](https://github.com/ardatan/graphql-mesh/commit/2410c44712ecc0d2e3f7eaaa03d854a32dc847de)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-mesh/transport-common@^1.0.14` ↗︎](https://www.npmjs.com/package/@graphql-mesh/transport-common/v/1.0.14)
    (from `^1.0.13`, in `dependencies`)
- Updated dependencies
  [[`0028f3b`](https://github.com/ardatan/graphql-mesh/commit/0028f3bf555488ac91d3d92ac9bb33911fb79904)]:
  - @graphql-mesh/string-interpolation@0.5.11

## 0.2.11

### Patch Changes

- [#9120](https://github.com/ardatan/graphql-mesh/pull/9120)
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^11.0.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.0.0)
    (from `^10.11.0`, in `dependencies`)

- [#9129](https://github.com/ardatan/graphql-mesh/pull/9129)
  [`3f91b5a`](https://github.com/ardatan/graphql-mesh/commit/3f91b5a5ca6dcb470e0e3897dd96c607f6e358c8)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-mesh/transport-common@^1.0.13` ↗︎](https://www.npmjs.com/package/@graphql-mesh/transport-common/v/1.0.13)
    (from `^1.0.0`, in `dependencies`)
- Updated dependencies
  [[`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948)]:
  - @graphql-mesh/cross-helpers@0.4.12

## 0.2.10

### Patch Changes

- Updated dependencies
  [[`30e8e32`](https://github.com/ardatan/graphql-mesh/commit/30e8e324ca3e011530c3d6f61856f6dd69b582e9)]:
  - @graphql-mesh/string-interpolation@0.5.10

## 0.2.9

### Patch Changes

- [#9066](https://github.com/ardatan/graphql-mesh/pull/9066)
  [`2b1c3ae`](https://github.com/ardatan/graphql-mesh/commit/2b1c3ae0dd9b470a9779d0eaa78df4b6989ac5bc)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@grpc/grpc-js@^1.14.3` ↗︎](https://www.npmjs.com/package/@grpc/grpc-js/v/1.14.3) (from
    `^1.14.2`, in `dependencies`)

- [#9100](https://github.com/ardatan/graphql-mesh/pull/9100)
  [`81f5680`](https://github.com/ardatan/graphql-mesh/commit/81f5680e667099ea92367f25985fe4119a97272a)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`protobufjs@^8.0.0` ↗︎](https://www.npmjs.com/package/protobufjs/v/8.0.0)
    (from `^7.2.5`, in `dependencies`)

## 0.2.8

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
    [`@grpc/grpc-js@^1.14.2` ↗︎](https://www.npmjs.com/package/@grpc/grpc-js/v/1.14.2) (from
    `^1.1.7`, in `dependencies`)
- Updated dependencies
  [[`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2)]:
  - @graphql-mesh/cross-helpers@0.4.11

## 0.2.7

### Patch Changes

- [#8745](https://github.com/ardatan/graphql-mesh/pull/8745)
  [`dfc6bc1`](https://github.com/ardatan/graphql-mesh/commit/dfc6bc10769092e6e44bf93a516f8d4e3dd1c681)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-mesh/transport-common@^1.0.0` ↗︎](https://www.npmjs.com/package/@graphql-mesh/transport-common/v/1.0.0)
    (from `^0.7.13`, in `dependencies`)
- Updated dependencies
  [[`f7ce86c`](https://github.com/ardatan/graphql-mesh/commit/f7ce86c86a170dc62ac88caea4a6ad6979249571)]:
  - @graphql-mesh/string-interpolation@0.5.9

## 0.2.6

### Patch Changes

- [`84d2038`](https://github.com/ardatan/graphql-mesh/commit/84d2038b18d4a82b46a2ebdfbb06cfa791835631)
  Thanks [@ardatan](https://github.com/ardatan)! - Improve gRPC compat

## 0.2.5

### Patch Changes

- [#8433](https://github.com/ardatan/graphql-mesh/pull/8433)
  [`903124f`](https://github.com/ardatan/graphql-mesh/commit/903124f8245a518aac50ef8d0eff2fef01a206f2)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@whatwg-node/disposablestack@^0.0.6` ↗︎](https://www.npmjs.com/package/@whatwg-node/disposablestack/v/0.0.6)
    (from `^0.0.5`, in `dependencies`)

## 0.2.4

### Patch Changes

- [#8375](https://github.com/ardatan/graphql-mesh/pull/8375)
  [`b44f8b7`](https://github.com/ardatan/graphql-mesh/commit/b44f8b7a413c8adb213b22fb8a243ca6aa06d2bd)
  Thanks [@ardatan](https://github.com/ardatan)! - More clear key-value pairs in the logs

## 0.2.3

### Patch Changes

- [#8362](https://github.com/ardatan/graphql-mesh/pull/8362)
  [`ce5e094`](https://github.com/ardatan/graphql-mesh/commit/ce5e0941e5a9445a0844d7225cf950a813011e9a)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.8.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.8.0)
    (from `^10.6.0`, in `dependencies`)
- Updated dependencies
  [[`ce5e094`](https://github.com/ardatan/graphql-mesh/commit/ce5e0941e5a9445a0844d7225cf950a813011e9a)]:
  - @graphql-mesh/cross-helpers@0.4.10

## 0.2.2

### Patch Changes

- [#8289](https://github.com/ardatan/graphql-mesh/pull/8289)
  [`c54e361`](https://github.com/ardatan/graphql-mesh/commit/c54e36110256541e03380b0d537085848169116b)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Added dependency [`micromatch@^4.0.8` ↗︎](https://www.npmjs.com/package/micromatch/v/4.0.8) (to
    `dependencies`)

- [#8289](https://github.com/ardatan/graphql-mesh/pull/8289)
  [`c54e361`](https://github.com/ardatan/graphql-mesh/commit/c54e36110256541e03380b0d537085848169116b)
  Thanks [@ardatan](https://github.com/ardatan)! - New option `selectQueryOrMutationField` to decide
  which field belongs to which root type explicitly.

  ```ts filename="mesh.config.ts"
  import { defineConfig } from '@graphql-mesh/compose-cli'
  import loadGrpcSubgraph from '@omnigraph/grpc'

  export const composeConfig = defineConfig({
    subgraphs: [
      {
        sourceHandler: loadGrpcSubgraph('MyGrpcApi', {
          /** .. **/

          // Prefix to collect Query method default: list, get
          prefixQueryMethod: ['list', 'get'],

          // Select certain fields as Query or Mutation
          // This overrides `prefixQueryMethod`
          selectQueryOrMutationField: [
            {
              // You can use a pattern matching with *
              fieldName: '*RetrieveMovies',
              type: 'Query'
            },
            // Or you can use a specific field name
            // This will make the field GetMovie available as a Mutation
            // Because it would be Query because of `prefixQueryMethod`
            {
              fieldName: 'GetMovie',
              type: 'Mutation'
            }
          ]
        })
      }
    ]
  })
  ```

- Updated dependencies
  [[`78c202e`](https://github.com/ardatan/graphql-mesh/commit/78c202ef8824607e27de1dcc5076c82a02ef86cd)]:
  - @graphql-mesh/string-interpolation@0.5.8

## 0.2.1

### Patch Changes

- [#8270](https://github.com/ardatan/graphql-mesh/pull/8270)
  [`d3656b6`](https://github.com/ardatan/graphql-mesh/commit/d3656b60fe47c74122e9dfad28273426b07b42ab)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`graphql-compose@^9.1.0` ↗︎](https://www.npmjs.com/package/graphql-compose/v/9.1.0) (from
    `^9.0.11`, in `dependencies`)

## 0.2.0

### Minor Changes

- [#8203](https://github.com/ardatan/graphql-mesh/pull/8203)
  [`c541164`](https://github.com/ardatan/graphql-mesh/commit/c541164f9d02fcc70389ee768610921ff0e622e6)
  Thanks [@ardatan](https://github.com/ardatan)! - Handle multiple gRPC services correctly in a
  supergraph

  Previously multiple directives on Query type conflicting, which needs to be fixed on Gateway
  runtime later, but for now, it should be already in the transport directive. And this change fixes
  the issue before the gateway runtime fix.

  Generated schema will be different so this can be considered a breaking change but it will be no
  functional change for the existing users.

## 0.1.3

### Patch Changes

- Updated dependencies
  [[`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9),
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9)]:
  - @graphql-mesh/cross-helpers@0.4.9
  - @graphql-mesh/string-interpolation@0.5.7

## 0.1.2

### Patch Changes

- [#7978](https://github.com/ardatan/graphql-mesh/pull/7978)
  [`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.6.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.6.0)
    (from `^10.5.5`, in `dependencies`)
- Updated dependencies
  [[`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac)]:
  - @graphql-mesh/cross-helpers@0.4.8

## 0.1.1

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/transport-common@0.7.13

## 0.1.0

### Minor Changes

- [#7866](https://github.com/ardatan/graphql-mesh/pull/7866)
  [`0788b5d`](https://github.com/ardatan/graphql-mesh/commit/0788b5d76b7439af804781a33cb3c065c524dd63)
  Thanks [@renovate](https://github.com/apps/renovate)! - Use shared TransportOptions scalar in all
  transport directive definitions

## 0.0.1

### Patch Changes

- Updated dependencies
  [[`de41fc2`](https://github.com/ardatan/graphql-mesh/commit/de41fc2932433f8da35b9de9492720e6c8c100af)]:
  - @graphql-mesh/transport-common@0.7.12
