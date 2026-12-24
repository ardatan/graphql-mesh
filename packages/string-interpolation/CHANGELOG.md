# @graphql-mesh/string-interpolation

## 0.6.5

### Patch Changes

#### Updated dependencies

[`703c714`](https://github.com/ardatan/graphql-mesh/commit/703c714c3ce05098616867e2df9591e511b0dc40)
·
[`5855ae7`](https://github.com/ardatan/graphql-mesh/commit/5855ae7c961d9ffbf672cabf43fa1fcbc06012ff)

- `@graphql-mesh/json-selection@0.1.4`

## 0.6.4

### Patch Changes

- Updated dependencies
  [[`b2f2a0e`](https://github.com/ardatan/graphql-mesh/commit/b2f2a0e28f2935e42c5681b5ffea0023cca83991)]:
  - @graphql-mesh/json-selection@0.1.3

## 0.6.3

### Patch Changes

- [#10126](https://github.com/ardatan/graphql-mesh/pull/10126)
  [`97706e4`](https://github.com/ardatan/graphql-mesh/commit/97706e4952e98ddb0fb0489b9273ab3d21d35f97)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`tslib@^2.9.1` ↗︎](https://www.npmjs.com/package/tslib/v/2.9.1) (from
    `^2.4.0`, in `dependencies`)
- Updated dependencies
  [[`97706e4`](https://github.com/ardatan/graphql-mesh/commit/97706e4952e98ddb0fb0489b9273ab3d21d35f97)]:
  - @graphql-mesh/json-selection@0.1.2

## 0.6.2

### Patch Changes

- Updated dependencies
  [[`5d1b95f`](https://github.com/ardatan/graphql-mesh/commit/5d1b95f82298e6581eadb063320b31f716a5e3b1)]:
  - @graphql-mesh/json-selection@0.1.1

## 0.6.1

### Patch Changes

- [#10072](https://github.com/ardatan/graphql-mesh/pull/10072)
  [`3bb25bd`](https://github.com/ardatan/graphql-mesh/commit/3bb25bd846dcf08b266e6d700d1a9427bd3c0423)
  Thanks [@ardatan](https://github.com/ardatan)! - Fix npm publish leaking Yarn `workspace:`
  dependency ranges.

  The Mesh v2 stable release published tarballs whose `package.json` still contained `workspace:*`
  for internal packages (for example `@graphql-mesh/fusion-runtime`, `@graphql-tools/federation`,
  `@graphql-tools/stitch`, and `@graphql-tools/delegate`). Consumers outside this monorepo cannot
  resolve those ranges, so installs fail with errors like `Workspace not found`.

  Root cause: bob copies dependency ranges into `dist/package.json` unchanged, and
  `changeset publish` uses `npm publish` rather than `yarn npm publish`, so Yarn never rewrites
  `workspace:` before upload. This patch republishes the affected packages with concrete semver
  ranges and adds a pre-publish rewrite plus pack guard so the next CI release cannot leak
  `workspace:` again.

## 0.6.0

### Minor Changes

- [#10068](https://github.com/ardatan/graphql-mesh/pull/10068)
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f)
  Thanks [@ardatan](https://github.com/ardatan)! - Consistent $-prefixed interpolation, fallback
  operators, and shared JSONSelection

  ### Why

  Mesh templates, binder DSLs, Connect selections, and WebSocket connectionParams used overlapping
  but inconsistent placeholder syntax. A shared evaluator and $-prefixed aliases keep authors on one
  mental model without breaking legacy {env.*} forms.

  ### What changed
  - stringInterpolator resolves {$env._}, {$args._}, {$context._}, {$this._} (alias of {root._}),
    and {$request.headers._}, plus $env.* / $args.* in binder DSLs, alongside legacy {env._} /
    {args._} / {context._} / {root._}.
  - Braced templates support ?? and ?! fallbacks ({$env.API_HOST ?? "localhost"}), including after
    ->first / ->last / ->size. Shared helpers live in @graphql-mesh/json-selection.
  - getInterpolatedOptionsFactory keeps typed placeholder results (objects, arrays, numbers,
    booleans) for maps such as WebSocket connectionParams. HTTP header maps still use
    getInterpolatedHeadersFactory.
  - New @graphql-mesh/json-selection package hosts applySelection and related helpers.
    transport-connect depends on it and re-exports applySelection from
    @graphql-mesh/transport-connect/selection.

  ### Migration

  ```ts
  // Before
  "{env.API_HOST}"
  "{context.auth}"

  // After (legacy forms still work)
  "{$env.API_HOST ?? "localhost"}"
  // connectionParams object placeholders keep object shape via getInterpolatedOptionsFactory
  ```

  ```ts
  import { applySelection } from '@graphql-mesh/json-selection'
  // or
  import { applySelection } from '@graphql-mesh/transport-connect/selection'
  ```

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

### Patch Changes

- [#10068](https://github.com/ardatan/graphql-mesh/pull/10068)
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f)
  Thanks [@ardatan](https://github.com/ardatan)! - REST, OpenAPI, JSON Schema, and RAML subgraphs
  cut over to Federation Connectors on transport-connect

  ### Why

  Mesh REST-family subgraphs previously used a separate transport-rest stack (@httpOperation / kind:
  "rest"). Apollo Connectors connect/v0.4 is the shared HTTP mapping model for Hive Gateway and
  Apollo Router, so Mesh completes a direct cutover to @graphql-mesh/transport-connect (kind:
  "connect") without an intermediate rest transport step.

  ### What changed
  - Loaders for JSON Schema, OpenAPI, and RAML emit @source / @connect (connect/v0.4) and run on
    transport-connect. @graphql-mesh/transport-rest and kind: "rest" / @httpOperation are removed.
  - Connect $config is read from ConnectTransportOptions.config (transportEntry.options.config /
    @transport options.config) and forwarded into path, header, queryParams, body, and selection
    evaluation.
  - http.queryParams evaluates as an object mapping: bare $args, named fields, null omit, repeated
    array params, and append-only merge of source then connect queryParams. Nested object flattening
    and related qs options are no longer applied in the transport; loaders bake those shapes into
    the selection instead.
  - Type-level @connect entity refs support real list batching via $batch (path, queryParams, body,
    or header value), with optional batch.maxSize chunking. Mixing $batch with $this, field-level
    $batch, or keys absent from selection is rejected.
  - Connect v0.4 targets Federation 2.14 (FEDERATION_LINK_URL). Mesh Compose rewrites Federation
    @link versions above Guild's highest supported version down to that version (up to v2.14) before
    composing.
  - Connectors reprocess / multipart / entity-key edge cases: preserveExistingFieldResolvers skips
    already-wired @connect fields; multipart takes precedence for File args; empty unsupported-MIME
    bodies only after a successful 0-byte drain.
  - Frozen resolver argument objects are copied before mutation so executors that pass
    non-extensible args no longer throw.
  - json-machete exports joinUrlPreservingPathAmpersands so literal & characters in URL paths are
    kept; transport-connect and OData/JSON Schema loaders use it.

  ### Migration

  ```graphql
  # Before
  schema @transport(kind: "rest", ...)

  # After
  schema
    @transport(
      kind: "connect"
      options: { config: { apiKey: "{$env.API_KEY}" } }
    )
  ```

  ```graphql
  # Entity batching
  type Product
    @connect(
      http: { GET: "/products", queryParams: { ids: "$batch.id" } }
      selection: "id name"
      entity: true
    )
    @key(fields: "id")
  ```

  Replace imports of @graphql-mesh/transport-rest with @graphql-mesh/transport-connect. Subgraphs
  that need Apollo Router Connectors need Federation @link 2.14 and Router 2.15.0 or newer.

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
  [[`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f),
  [`ba37943`](https://github.com/ardatan/graphql-mesh/commit/ba379435f3d5cf5fcaacde4ff97eccedf31806bd),
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f),
  [`a584bb7`](https://github.com/ardatan/graphql-mesh/commit/a584bb722b482e0cf71f2ef35f6c6c03166724d1),
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f)]:
  - @graphql-mesh/json-selection@0.1.0

## 0.5.18

### Patch Changes

- [#9465](https://github.com/ardatan/graphql-mesh/pull/9465)
  [`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9)
  Thanks [@zcag](https://github.com/zcag)! - dependencies updates:
  - Updated dependency [`dayjs@^1.11.21` ↗︎](https://www.npmjs.com/package/dayjs/v/1.11.21) (from
    `^1.11.20`, in `dependencies`)

## 0.5.17

### Patch Changes

- [#9512](https://github.com/ardatan/graphql-mesh/pull/9512)
  [`06c0dee`](https://github.com/ardatan/graphql-mesh/commit/06c0deed78c53a092b423a8ca360515105127d10)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`dayjs@^1.11.21` ↗︎](https://www.npmjs.com/package/dayjs/v/1.11.21) (from
    `^1.11.20`, in `dependencies`)

## 0.5.16

### Patch Changes

- [`94fbfbd`](https://github.com/ardatan/graphql-mesh/commit/94fbfbd41d56cfba3d11a7c3dc21b200a1f89069)
  Thanks [@ardatan](https://github.com/ardatan)! - When `{missing}` tries to interpolate `missing`
  key from the context, it returns `undefined`. If the entire string is just the placeholder, it
  should return `undefined` instead of the string with `undefined` in it. This change adds a check
  for this case and returns `undefined` when the entire string is a placeholder for an undefined
  value.

## 0.5.15

### Patch Changes

- [`339c32c`](https://github.com/ardatan/graphql-mesh/commit/339c32c44b5dfbc810c0cf3455b2ff068b5c5b00)
  Thanks [@ardatan](https://github.com/ardatan)! - Do not treat empty strings as undefined

## 0.5.14

### Patch Changes

- [#9348](https://github.com/ardatan/graphql-mesh/pull/9348)
  [`3ad6a00`](https://github.com/ardatan/graphql-mesh/commit/3ad6a005a9daa1f93a4286dc3d240acd1059f53f)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency [`dayjs@^1.11.20` ↗︎](https://www.npmjs.com/package/dayjs/v/1.11.20) (from
    `1.11.20`, in `dependencies`)
  - Updated dependency [`json-pointer@^0.6.2` ↗︎](https://www.npmjs.com/package/json-pointer/v/0.6.2)
    (from `0.6.2`, in `dependencies`)
  - Updated dependency [`lodash.get@^4.4.2` ↗︎](https://www.npmjs.com/package/lodash.get/v/4.4.2)
    (from `4.4.2`, in `dependencies`)

## 0.5.13

### Patch Changes

- [#9347](https://github.com/ardatan/graphql-mesh/pull/9347)
  [`13af2ff`](https://github.com/ardatan/graphql-mesh/commit/13af2ff997cc63953ff50198d1851f8b7101c292)
  Thanks [@ardatan](https://github.com/ardatan)! - If the entire interpolation string is a
  placeholder for a value, then return that value;

  If `{ args: { n: 1, flag: true, name: 'test' } }` is passed as data,
  - `{args}` will return `{ n: 1, flag: true, name: 'test' }`
  - `{args.name}` will return `"test"`
  - `{args.n}` will return `1`
  - `{args.flag}` will return `true`

## 0.5.12

### Patch Changes

- [#9301](https://github.com/ardatan/graphql-mesh/pull/9301)
  [`5d38d11`](https://github.com/ardatan/graphql-mesh/commit/5d38d11174172e27f3f0fd7588a83d481117d96c)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`dayjs@1.11.20` ↗︎](https://www.npmjs.com/package/dayjs/v/1.11.20) (from
    `1.11.19`, in `dependencies`)

## 0.5.11

### Patch Changes

- [#9151](https://github.com/ardatan/graphql-mesh/pull/9151)
  [`0028f3b`](https://github.com/ardatan/graphql-mesh/commit/0028f3bf555488ac91d3d92ac9bb33911fb79904)
  Thanks [@ardatan](https://github.com/ardatan)! - Return `undefined` when interpolated string is
  completely an expression that resolves to `undefined`

  ```js
  stringInterpolator.parse('{missing}', {})
  ```

  will now return `undefined` instead of the string `''`.

  Also if the given string is `undefined`, return an undefined too;

  ```js
  stringInterpolator.parse(undefined, {})
  ```

  will return `undefined` instead of the string `''`.

## 0.5.10

### Patch Changes

- [#9114](https://github.com/ardatan/graphql-mesh/pull/9114)
  [`30e8e32`](https://github.com/ardatan/graphql-mesh/commit/30e8e324ca3e011530c3d6f61856f6dd69b582e9)
  Thanks [@tazsingh](https://github.com/tazsingh)! - Fix string interpolation of objects

## 0.5.9

### Patch Changes

- [#8731](https://github.com/ardatan/graphql-mesh/pull/8731)
  [`f7ce86c`](https://github.com/ardatan/graphql-mesh/commit/f7ce86c86a170dc62ac88caea4a6ad6979249571)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`dayjs@1.11.18` ↗︎](https://www.npmjs.com/package/dayjs/v/1.11.18) (from
    `1.11.13`, in `dependencies`)

## 0.5.8

### Patch Changes

- [#8301](https://github.com/ardatan/graphql-mesh/pull/8301)
  [`78c202e`](https://github.com/ardatan/graphql-mesh/commit/78c202ef8824607e27de1dcc5076c82a02ef86cd)
  Thanks [@ardatan](https://github.com/ardatan)! - Avoid logging sensitive data directly. Instead,
  log a generic error message without including the potentially sensitive str variable. This way, it
  still notifies of errors without risking the exposure of sensitive information.
  - Replace the logging statement on line 176 in `packages/string-interpolation/src/interpolator.js`
    to avoid logging the `str` variable.
  - Ensure that the new logging statement provides enough information to debug the issue without
    exposing sensitive data.

## 0.5.7

### Patch Changes

- [#8092](https://github.com/ardatan/graphql-mesh/pull/8092)
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Added dependency [`tslib@^2.4.0` ↗︎](https://www.npmjs.com/package/tslib/v/2.4.0) (to
    `dependencies`)
  - Removed dependency [`tslib@^2.4.0` ↗︎](https://www.npmjs.com/package/tslib/v/2.4.0) (from
    `peerDependencies`)

## 0.5.6

### Patch Changes

- [#7543](https://github.com/ardatan/graphql-mesh/pull/7543)
  [`13fa835`](https://github.com/ardatan/graphql-mesh/commit/13fa835036c3671305fc831fa236f110c33d9965)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`dayjs@1.11.13` ↗︎](https://www.npmjs.com/package/dayjs/v/1.11.13) (from
    `1.11.12`, in `dependencies`)

## 0.5.5

### Patch Changes

- [#7311](https://github.com/ardatan/graphql-mesh/pull/7311)
  [`b01f3ea`](https://github.com/ardatan/graphql-mesh/commit/b01f3eabdc42d8905e8d586a4845e8394c094033)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`dayjs@1.11.12` ↗︎](https://www.npmjs.com/package/dayjs/v/1.11.12) (from
    `1.11.11`, in `dependencies`)

- [#7323](https://github.com/ardatan/graphql-mesh/pull/7323)
  [`0bdc18d`](https://github.com/ardatan/graphql-mesh/commit/0bdc18df3d150a61abf987b8829934ed4ca02eed)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`dayjs@1.11.12` ↗︎](https://www.npmjs.com/package/dayjs/v/1.11.12) (from
    `1.11.11`, in `dependencies`)

## 0.5.4

### Patch Changes

- [#6904](https://github.com/ardatan/graphql-mesh/pull/6904)
  [`3d88cb8`](https://github.com/ardatan/graphql-mesh/commit/3d88cb8ff1829081411fcb2051ad18d7f89536ba)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`dayjs@1.11.11` ↗︎](https://www.npmjs.com/package/dayjs/v/1.11.11) (from
    `1.11.10`, in `dependencies`)

## 0.5.3

### Patch Changes

- [#6138](https://github.com/ardatan/graphql-mesh/pull/6138)
  [`b4d38c55d`](https://github.com/ardatan/graphql-mesh/commit/b4d38c55df8c4d2aeb98325555979eb09d065906)
  Thanks [@Pagebakers](https://github.com/Pagebakers)! - Fixed issue where applyRule() would handle
  falsy replacements incorrectly

## 0.5.2

### Patch Changes

- [#5982](https://github.com/Urigo/graphql-mesh/pull/5982)
  [`8e1056cf9`](https://github.com/Urigo/graphql-mesh/commit/8e1056cf91b0e7069499f5102aaed163a0168597)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`dayjs@1.11.10` ↗︎](https://www.npmjs.com/package/dayjs/v/1.11.10) (from
    `1.11.9`, in `dependencies`)

## 0.5.1

### Patch Changes

- [#5626](https://github.com/Urigo/graphql-mesh/pull/5626)
  [`fba66c6fc`](https://github.com/Urigo/graphql-mesh/commit/fba66c6fc7a0ca15393df8ae5382d97eb0ae8fcf)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`dayjs@1.11.9` ↗︎](https://www.npmjs.com/package/dayjs/v/1.11.9) (from
    `1.11.8`, in `dependencies`)

## 0.5.0

### Minor Changes

- [#5449](https://github.com/Urigo/graphql-mesh/pull/5449)
  [`ef520d91e`](https://github.com/Urigo/graphql-mesh/commit/ef520d91e6d1800ed63ef016ed74084261788371)
  Thanks [@ardatan](https://github.com/ardatan)! - Drop Node 14 support and require Node 16 or
  higher

### Patch Changes

- [#5506](https://github.com/Urigo/graphql-mesh/pull/5506)
  [`3d9218360`](https://github.com/Urigo/graphql-mesh/commit/3d9218360dff838b9d3c731c92b3b6e8ad52e2c7)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`dayjs@1.11.8` ↗︎](https://www.npmjs.com/package/dayjs/v/1.11.8) (from
    `1.11.7`, in `dependencies`)

## 0.4.4

### Patch Changes

- [`abc0c8747`](https://github.com/Urigo/graphql-mesh/commit/abc0c8747b274e011f5b8387233fe96d4f702035)
  Thanks [@ardatan](https://github.com/ardatan)! - Do not set empty header values

## 0.4.3

### Patch Changes

- [#5252](https://github.com/Urigo/graphql-mesh/pull/5252)
  [`c90eb5ac6`](https://github.com/Urigo/graphql-mesh/commit/c90eb5ac631507de1f49db68ca681193cc5a20b5)
  Thanks [@ardatan](https://github.com/ardatan)! - Make shared packages peer dependency

## 0.4.2

### Patch Changes

- [#4930](https://github.com/Urigo/graphql-mesh/pull/4930)
  [`c015b02a1`](https://github.com/Urigo/graphql-mesh/commit/c015b02a1aa50e4d760c3fd59f76dc5dfe587664)
  Thanks [@gilgardosh](https://github.com/gilgardosh)! - Prettier fixes

- [#4999](https://github.com/Urigo/graphql-mesh/pull/4999)
  [`fb9113d5b`](https://github.com/Urigo/graphql-mesh/commit/fb9113d5bfc4865d51f9cb1bd3236c7c0c27b170)
  Thanks [@mhassan1](https://github.com/mhassan1)! - Added missing `tslib` dependency

## 0.4.1

### Patch Changes

- [#4910](https://github.com/Urigo/graphql-mesh/pull/4910)
  [`deb9912e0`](https://github.com/Urigo/graphql-mesh/commit/deb9912e0bc2ae782c9570b60a7224b47af341eb)
  Thanks [@ardatan](https://github.com/ardatan)! - Fixes for ESM

## 0.4.0

### Minor Changes

- [#4821](https://github.com/Urigo/graphql-mesh/pull/4821)
  [`1a28c92c2`](https://github.com/Urigo/graphql-mesh/commit/1a28c92c2d67b89b48581b7bb1414d1404428cdb)
  Thanks [@ardatan](https://github.com/ardatan)! - Update build flow to fully support both CommonJS
  and ESM

### Patch Changes

- [#4898](https://github.com/Urigo/graphql-mesh/pull/4898)
  [`5ed3435b8`](https://github.com/Urigo/graphql-mesh/commit/5ed3435b8fdfd115566ef548f044884628d39211)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`dayjs@1.11.7` ↗︎](https://www.npmjs.com/package/dayjs/v/1.11.7) (from
    `1.11.6`, in `dependencies`)

## 0.3.3

### Patch Changes

- [#4719](https://github.com/Urigo/graphql-mesh/pull/4719)
  [`5c87cfc60`](https://github.com/Urigo/graphql-mesh/commit/5c87cfc60501213e8701482b093490ec1a5fce23)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`dayjs@1.11.6` ↗︎](https://www.npmjs.com/package/dayjs/v/1.11.6) (from
    `1.11.5`, in `dependencies`)

## 0.3.2

### Patch Changes

- [#4310](https://github.com/Urigo/graphql-mesh/pull/4310)
  [`2ad667d96`](https://github.com/Urigo/graphql-mesh/commit/2ad667d964545ed47170cfa4f9393282edc2073b)
  Thanks [@belgattitude](https://github.com/belgattitude)! - Add MIT licence field in package.json

## 0.3.1

### Patch Changes

- [#4298](https://github.com/Urigo/graphql-mesh/pull/4298)
  [`991373717`](https://github.com/Urigo/graphql-mesh/commit/99137371708b7fe12b32dfcfe93d535507a7f968)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`dayjs@1.11.5` ↗︎](https://www.npmjs.com/package/dayjs/v/1.11.5) (was
    `1.11.4`, in `dependencies`)

## 0.3.0

### Minor Changes

- 13b9b30f7: Add interpolation strings to the generated MeshContext type

## 0.2.0

### Minor Changes

- 974e703e2: No longer import entire lodash library but instead individual smaller packages

### Patch Changes

- 974e703e2: Cleanup dependencies
- 974e703e2: Use deeper lodash imports to have better treeshaking and avoid using eval

## 0.1.0

### Minor Changes

- 2e9addd80: Use platform agnostic json-pointer instead of json-ptr

### Patch Changes

- 2e9addd80: Bump cross-undici-fetch for Node 18 compat

## 0.0.1

### Patch Changes

- 7856f92d3: Bump all packages
