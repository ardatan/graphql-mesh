# @graphql-mesh/transport-connect

## 0.14.4

### Patch Changes

#### dependencies updates:

[#10371](https://github.com/ardatan/graphql-mesh/pull/10371) · [`5906ffc`](https://github.com/ardatan/graphql-mesh/commit/5906ffce52503ff0fd53b26a3b3d6d3d515c21a5) · Thanks [@dependabot](https://github.com/apps/dependabot)

- Updated dependency [`fast-xml-parser@^5.12.2` ↗︎](https://www.npmjs.com/package/fast-xml-parser/v/5.12.2) (from `^5.12.1`, in `dependencies`)

#### dependencies updates:

[#10373](https://github.com/ardatan/graphql-mesh/pull/10373) · [`10026a0`](https://github.com/ardatan/graphql-mesh/commit/10026a004d89a58556a963fe374ecc8a327868dd) · Thanks [@dependabot](https://github.com/apps/dependabot)

- Updated dependency [`@apollo/subgraph@^2.17.2` ↗︎](https://www.npmjs.com/package/@apollo/subgraph/v/2.17.2) (from `^2.17.1`, in `dependencies`)

#### Updated dependencies

[`f1ab847`](https://github.com/ardatan/graphql-mesh/commit/f1ab847fba9ee9adccc65e10b3ebc46051400ef3) · [`c685a66`](https://github.com/ardatan/graphql-mesh/commit/c685a66ace1da1447bc8176a43868087ab593c19)

- `@graphql-mesh/utils@0.108.8`
- `json-machete@0.98.3`

## 0.14.3

### Patch Changes

#### dependencies updates:

[#10281](https://github.com/ardatan/graphql-mesh/pull/10281) ·
[`703c714`](https://github.com/ardatan/graphql-mesh/commit/703c714c3ce05098616867e2df9591e511b0dc40)
· Thanks [@dependabot](https://github.com/apps/dependabot)

- Updated dependency
  [`@graphql-tools/utils@^13.2.4` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/13.2.4)
  (from `^13.2.3`, in `dependencies`)

#### Remove unused loader pubsub options and deprecated helper exports.

[#10291](https://github.com/ardatan/graphql-mesh/pull/10291) ·
[`5855ae7`](https://github.com/ardatan/graphql-mesh/commit/5855ae7c961d9ffbf672cabf43fa1fcbc06012ff)
· Thanks [@dependabot](https://github.com/apps/dependabot)

Migration:

- JSON Schema, OpenAPI, and RAML loaders no longer accept `pubsub`. Pass PubSub to the Mesh or
  Gateway runtime. Loaders still keep pubsub directives and do not install subscription resolvers.
- Import `applySelection` from `@graphql-mesh/json-selection`.
  `@graphql-mesh/transport-connect/selection` is removed.
- Use `JSONSelectionExtras` instead of `ConnectSelectionExtras`.
- Use `BuildSubgraphTypeDefs` instead of `BuildSubgraphSchemaTypeDefs`.
- Use `buildDiscriminatorAbstractSpread` instead of `buildDiscriminatorTypenameSelection`.
- Use `withRenamedEnumDefaults` instead of `withRenamedEnumDefault`.
- Stop calling `collapseSingletonXmlArrays`. Connect XML results are normalized internally.
- Mongo `@mongo` directives should use `query` and `sort`. The deprecated `filter`, `where`, and
  `orderBy` arguments are removed.
- Use `planSelection` instead of `collectBelongsToJoins`, and `parseSqlDirectiveMappings` instead of
  `parseArgsAndSelection`. The deprecated SQL `encodeCursor` and `decodeCursor` helpers are removed.
- SOAP still re-exports `CONNECT_LINK_URL`, `ConnectDirective`, `LinkDirective`, and
  `SourceDirective`. Those definitions now come from `@graphql-mesh/transport-connect`.
- Mesh JSON Schema, OpenAPI, and RAML handlers still accept `pubsub` from Mesh handler options. They
  no longer forward it to the loaders.
- `restoreExtraDirectives` stays exported from `@graphql-mesh/fusion-runtime` and remains a no-op.

#### Updated dependencies

[`703c714`](https://github.com/ardatan/graphql-mesh/commit/703c714c3ce05098616867e2df9591e511b0dc40)
·
[`703c714`](https://github.com/ardatan/graphql-mesh/commit/703c714c3ce05098616867e2df9591e511b0dc40)
·
[`703c714`](https://github.com/ardatan/graphql-mesh/commit/703c714c3ce05098616867e2df9591e511b0dc40)
·
[`703c714`](https://github.com/ardatan/graphql-mesh/commit/703c714c3ce05098616867e2df9591e511b0dc40)
·
[`c772702`](https://github.com/ardatan/graphql-mesh/commit/c772702dfedd4d49f93dbd3ebb07da55acae9ebb)
·
[`703c714`](https://github.com/ardatan/graphql-mesh/commit/703c714c3ce05098616867e2df9591e511b0dc40)
·
[`4eb1af6`](https://github.com/ardatan/graphql-mesh/commit/4eb1af64512dcdb8cd52376d73a9809ea4c1a20d)
·
[`5855ae7`](https://github.com/ardatan/graphql-mesh/commit/5855ae7c961d9ffbf672cabf43fa1fcbc06012ff)
·
[`2c2080e`](https://github.com/ardatan/graphql-mesh/commit/2c2080ed80a00632134e673822fd9edd26d0e908)
·
[`c215ab6`](https://github.com/ardatan/graphql-mesh/commit/c215ab61011dccc1e35b26ef28f0e83d6ec08e02)

- `@graphql-mesh/cross-helpers@0.4.20`
- `@graphql-mesh/json-selection@0.1.4`
- `@graphql-mesh/transport-common@2.0.7`
- `@graphql-mesh/types@0.108.3`
- `@graphql-mesh/utils@0.108.7`
- `json-machete@0.98.2`
- `@graphql-mesh/string-interpolation@0.6.5`

## 0.14.2

### Patch Changes

#### multipart OData `$batch` GET parts now keep a blank line after embedded HTTP headers once RFC 2046 MIME framing consumes the CRLF before the next boundary (SAP Gateway 400 without it)

[#10253](https://github.com/ardatan/graphql-mesh/pull/10253) ·
[`6812da0`](https://github.com/ardatan/graphql-mesh/commit/6812da0c48b4dfcbe1e50e44396277829f9a8d09)
· Thanks [@ardatan](https://github.com/ardatan)

#### Updated dependencies

[`b4d2735`](https://github.com/ardatan/graphql-mesh/commit/b4d27356372daffff1a64d5f412c0c53dea05bec)
·
[`b4d2735`](https://github.com/ardatan/graphql-mesh/commit/b4d27356372daffff1a64d5f412c0c53dea05bec)
·
[`b4d2735`](https://github.com/ardatan/graphql-mesh/commit/b4d27356372daffff1a64d5f412c0c53dea05bec)
·
[`b4d2735`](https://github.com/ardatan/graphql-mesh/commit/b4d27356372daffff1a64d5f412c0c53dea05bec)
·
[`b4d2735`](https://github.com/ardatan/graphql-mesh/commit/b4d27356372daffff1a64d5f412c0c53dea05bec)
·
[`b4d2735`](https://github.com/ardatan/graphql-mesh/commit/b4d27356372daffff1a64d5f412c0c53dea05bec)

- `@graphql-mesh/transport-common@2.0.6`
- `@graphql-mesh/types@0.108.2`
- `@graphql-mesh/utils@0.108.6`

## 0.14.1

### Patch Changes

- [#10221](https://github.com/ardatan/graphql-mesh/pull/10221)
  [`0658641`](https://github.com/ardatan/graphql-mesh/commit/065864143f10f7545626f9e55afaaeb391ab6143)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`qs@^6.17.2` ↗︎](https://www.npmjs.com/package/qs/v/6.17.2) (from `^6.17.1`,
    in `dependencies`)

## 0.14.0

### Minor Changes

- [#10211](https://github.com/ardatan/graphql-mesh/pull/10211)
  [`ae16378`](https://github.com/ardatan/graphql-mesh/commit/ae16378da44fa81793097dd2c0a2f79765c9b912)
  Thanks [@ardatan](https://github.com/ardatan)! - SAP S/4HANA / OData V4 product-service
  compatibility: parentheses entity key URLs and standards-compliant multipart `$batch`.

  **Why:** Strict OData V4 backends (SAP S/4HANA product services) reject Mesh's historical
  key-as-segment URLs (`/EntitySet/key/`) and LF-only multipart `$batch` bodies that embed absolute
  request URLs.

  **What changed:**

  - `@omnigraph/odata` `entityKeyFormat: 'parentheses'` emits OData protocol paths such as
    `/Product('{$args.Product}')` (string/Guid keys quoted; numerics unquoted). Default remains
    `'path'`.
  - `transport-connect` multipart `$batch` now uses CRLF MIME lines and path-relative
    request-targets without a leading `/` (plus `Host`), matching OData 4.0 / SAP Gateway
    expectations (a leading `/` is an absolute-path ref vs the host root).

  SAP Gateway `X-CSRF-Token` for POST / `$batch` can be handled with a Hive Gateway `onFetch` plugin
  (see `/v2/examples/sap-s4-odata` and the inline helper in `e2e/odata-sap-products`). Transport
  stays free of SAP-specific CSRF.

  **Migration:** TripPin / MS Graph configs keep working with defaults. For SAP S/4HANA-style
  product services:

  ```ts
  loadODataSubgraph('ProductService', {
    endpoint: 'https://…/sap/opu/odata4/sap/api_product/srvd_a2x/sap/api_product/0001/',
    entityKeyFormat: 'parentheses',
    batch: 'multipart'
  })
  ```

## 0.13.5

### Patch Changes

- [#10184](https://github.com/ardatan/graphql-mesh/pull/10184)
  [`49a1281`](https://github.com/ardatan/graphql-mesh/commit/49a1281248b8f2f96c0234690e96397c2811e296)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@apollo/subgraph@^2.17.1` ↗︎](https://www.npmjs.com/package/@apollo/subgraph/v/2.17.1) (from
    `^2.17.0`, in `dependencies`)

- [#10184](https://github.com/ardatan/graphql-mesh/pull/10184)
  [`49a1281`](https://github.com/ardatan/graphql-mesh/commit/49a1281248b8f2f96c0234690e96397c2811e296)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@apollo/subgraph@^2.17.1` ↗︎](https://www.npmjs.com/package/@apollo/subgraph/v/2.17.1) (from
    `^2.17.0`, in `dependencies`)
- Updated dependencies
  [[`e6e0cfb`](https://github.com/ardatan/graphql-mesh/commit/e6e0cfb6e94f79494829b719c7242307f1098bbb),
  [`b2f2a0e`](https://github.com/ardatan/graphql-mesh/commit/b2f2a0e28f2935e42c5681b5ffea0023cca83991)]:
  - @graphql-mesh/utils@0.108.4
  - @graphql-mesh/json-selection@0.1.3
  - @graphql-mesh/string-interpolation@0.6.4
  - @graphql-mesh/transport-common@2.0.5

## 0.13.4

### Patch Changes

- [#10126](https://github.com/ardatan/graphql-mesh/pull/10126)
  [`97706e4`](https://github.com/ardatan/graphql-mesh/commit/97706e4952e98ddb0fb0489b9273ab3d21d35f97)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`tslib@^2.9.1` ↗︎](https://www.npmjs.com/package/tslib/v/2.9.1) (from
    `^2.4.0`, in `dependencies`)

- [#10136](https://github.com/ardatan/graphql-mesh/pull/10136)
  [`69e1973`](https://github.com/ardatan/graphql-mesh/commit/69e1973a713a97742d40bad1c5ec884f59fe8b8f)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-hive/signal@^3.1.0` ↗︎](https://www.npmjs.com/package/@graphql-hive/signal/v/3.1.0)
    (from `^3.0.0`, in `dependencies`)
- Updated dependencies
  [[`97706e4`](https://github.com/ardatan/graphql-mesh/commit/97706e4952e98ddb0fb0489b9273ab3d21d35f97),
  [`97706e4`](https://github.com/ardatan/graphql-mesh/commit/97706e4952e98ddb0fb0489b9273ab3d21d35f97),
  [`69e1973`](https://github.com/ardatan/graphql-mesh/commit/69e1973a713a97742d40bad1c5ec884f59fe8b8f),
  [`97706e4`](https://github.com/ardatan/graphql-mesh/commit/97706e4952e98ddb0fb0489b9273ab3d21d35f97),
  [`97706e4`](https://github.com/ardatan/graphql-mesh/commit/97706e4952e98ddb0fb0489b9273ab3d21d35f97),
  [`97706e4`](https://github.com/ardatan/graphql-mesh/commit/97706e4952e98ddb0fb0489b9273ab3d21d35f97)]:
  - @graphql-mesh/json-selection@0.1.2
  - @graphql-mesh/string-interpolation@0.6.3
  - @graphql-mesh/transport-common@2.0.4
  - @graphql-mesh/types@0.108.1
  - @graphql-mesh/utils@0.108.3
  - json-machete@0.98.1

## 0.13.3

### Patch Changes

- Updated dependencies
  [[`7ad5f24`](https://github.com/ardatan/graphql-mesh/commit/7ad5f24875f4affde1b8303e39706b53a074feff),
  [`5d1b95f`](https://github.com/ardatan/graphql-mesh/commit/5d1b95f82298e6581eadb063320b31f716a5e3b1)]:
  - @graphql-mesh/utils@0.108.2
  - @graphql-mesh/json-selection@0.1.1
  - @graphql-mesh/transport-common@2.0.3
  - @graphql-mesh/string-interpolation@0.6.2

## 0.13.2

### Patch Changes

- [#10075](https://github.com/ardatan/graphql-mesh/pull/10075)
  [`a5bef5c`](https://github.com/ardatan/graphql-mesh/commit/a5bef5c5660394ad0555169170a9cc843da39288)
  Thanks [@ardatan](https://github.com/ardatan)! - Fix Federation entity lookup and encapsulate
  roots when serving Mesh subgraph SDL.

  OpenAPI status unions that keep `@connect(entity: true)` on a Query field now wire
  `resolveReference` onto `@key` object members of the union, so `_entities` fills fields like
  `User.name` instead of returning a stub.

  `buildSubgraphSchema` installs local `@resolveTo` resolvers for encapsulate namespace fields
  (`sourceFieldName: "__typename"` returns an empty object; same-schema field targets delegate to
  the inaccessible source field) so HTTP transport does not forward client selections such as
  `gql { ... }` upstream.

## 0.13.1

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

- Updated dependencies
  [[`3bb25bd`](https://github.com/ardatan/graphql-mesh/commit/3bb25bd846dcf08b266e6d700d1a9427bd3c0423)]:
  - @graphql-mesh/string-interpolation@0.6.1
  - @graphql-mesh/transport-common@2.0.2
  - @graphql-mesh/utils@0.108.1

## 0.13.0

### Minor Changes

- [#10034](https://github.com/ardatan/graphql-mesh/pull/10034)
  [`f52707b`](https://github.com/ardatan/graphql-mesh/commit/f52707b55a1f57c83d912de0aab15e9dd7d2d362)
  Thanks [@ardatan](https://github.com/ardatan)! - Connect processDirectives no longer installs
  classic subscribers for @pubsubOperation

  ### Why

  @pubsubOperation is planned as a stitch Subscription hop via context.pubsub. Keeping classic
  subscribe/resolve installation inside Connect duplicated that path and forced a
  @graphql-hive/pubsub dependency on the Connect transport.

  ### What changed
  - Connect processDirectives no longer installs classic subscribe / resolve for @pubsubOperation,
    and ProcessDirectiveArgs no longer accepts pubsub.
  - The Connect transport no longer depends on @graphql-hive/pubsub.
  - Mesh v0 subscriptions reach the stitch planner through the stitching merger's schema-bound
    executor. Single-source bare merging switches to stitching when a source or additional type
    definitions declare a pubsub subscription.
  - OpenAPI, JSON Schema, and RAML handlers no longer install classic subscribers. Loaders still
    stamp pubsub directives for composition.

  ### Migration

  ```ts
  // Before: Connect processDirectives({ pubsub, ... }) wired classic subscribers
  // After: provide Mesh PubSub on the request context; stitch plans the hop
  context.pubsub // required for @pubsubOperation / @resolveTo(pubsubTopic:)
  ```

  Query and Mutation execution, custom subscription resolvers, event errors, aliases, and iterator
  cancellation retain their behavior.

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

- [#10068](https://github.com/ardatan/graphql-mesh/pull/10068)
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f)
  Thanks [@ardatan](https://github.com/ardatan)! - OData subgraphs emit Federation Connectors and
  run on transport-connect

  ### Why

  OData had a separate transport-odata stack and Mesh-specific HTTP directives. Aligning OData with
  Connectors lets the same SDL run on Hive Gateway and Apollo Router, and removes the Mesh-only
  OData transport.

  ### What changed
  - OData loaders emit @source / @connect / @key and run on @graphql-mesh/transport-connect (kind:
    "connect"). @graphql-mesh/transport-odata and Mesh OData HTTP directives (@entitySet*,
    @pluralNav, @boundFunction, @entityInfo, @abstractType, ...) are removed.
  - @source sets Accept: application/json;odata.metadata=minimal. Hive appends $select / $expand
    from the GraphQL selection.
  - Entity-set navigation uses /EntitySet/{$this.key}/Nav; nested-only uses {$this._odataId}/Nav.
  - Entity-set-backed types keep resolvable @key plus type-level @connect(entity: true). Nested-only
    or ambiguous types may emit @key(resolvable: false) when there is no type-level entity @connect.
  - finalizeConnectorsSupergraph attributes type-level @connect by source name before the first
    @join__type.
  - OData /$batch coalescing merges every in-flight request AbortSignal through abortSignalAll so
    cancelling one client does not abort the shared batch while others still need responses.

  ### Migration

  ```graphql
  # Before: Mesh OData directives + transport-odata
  # After: Connectors on transport-connect
  schema @transport(kind: "connect", ...)
  ```

  Regenerate composed SDL after upgrading. Remove dependencies on @graphql-mesh/transport-odata.

- [#9989](https://github.com/ardatan/graphql-mesh/pull/9989)
  [`a584bb7`](https://github.com/ardatan/graphql-mesh/commit/a584bb722b482e0cf71f2ef35f6c6c03166724d1)
  Thanks [@ardatan](https://github.com/ardatan)! - Move @pubsubOperation and @pubsubPublish to the
  published pubsub/v0.1 directive family

  ### Why

  PubSub directives lived under core/v0.1, which mixed transport lifecycle concerns with event
  wiring. A dedicated https://specs.graphql-mesh.dev/pubsub/v0.1 family, optional JSONSelection
  payloads, and gateway key injection make event-driven Federated subscriptions consistent with the
  stitch backbone.

  ### What changed
  - @pubsubOperation and @pubsubPublish move from core/v0.1 to pubsub/v0.1 with no backward
    compatibility for core/v0.1 pubsub imports. Mesh utils export MESH_PUBSUB_DIRECTIVES /
    MESH_PUBSUB_SPEC_URL and reject importing those directives from core/v0.1.
  - Both directives take required pubsubTopic: String! and optional selection: String (and optional
    subgraph). Shared applyPubSubSelection / toPubSubTopicKey live in @graphql-mesh/json-selection.
    pubsubTopic on publish is interpolated (subscribe already was).
  - Gateway @pubsubPublish injects discoverable entity key fields into the mutation selection when
    the client omitted them, publishes a key stub (or an explicit selection), then strips injected
    aliases from the client response. Subscribe hydration fills the rest.
  - A synchronous throw from pubsub.publish during @pubsubPublish is ignored the same way a rejected
    promise is: the mutation result is returned as is.
  - withFilter treats a synchronous throw from the filter function as a skipped event (same as a
    rejected promise or non-true result).

  ### Migration

  ```graphql
  # Before
  extend schema
    @link(
      url: "https://specs.graphql-mesh.dev/core/v0.1"
      import: ["@pubsubOperation", "@pubsubPublish"]
    )

  # After
  extend schema
    @link(
      url: "https://specs.graphql-mesh.dev/pubsub/v0.1"
      import: ["@pubsubOperation", "@pubsubPublish"]
    )
  ```

  ```graphql
  type Mutation {
    updatePost(id: ID!, title: String!): Post
      @pubsubPublish(pubsubTopic: "post:{$args.id}", selection: "{ id }")
  }
  ```

  @graphql-mesh/fusion-runtime takes a major bump for this family cutover.

- [#10068](https://github.com/ardatan/graphql-mesh/pull/10068)
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f)
  Thanks [@ardatan](https://github.com/ardatan)! - SOAP WSDL subgraphs emit Connectors with XML
  codec support on transport-connect

  ### Why

  SOAP previously used a dedicated @soap directive and transport-soap package. Emitting @source /
  @connect with JSONSelection envelopes lets SOAP ride the shared Connect HTTP stack, including Hive
  Gateway and Apollo Router, without a second transport.

  ### What changed
  - The SOAP WSDL loader emits @source / @connect (JSONSelection Envelope + XML codec via
    transport-connect) instead of @soap. @graphql-mesh/transport-soap is removed (breaking cutover,
    no dual-run).
  - When Content-Type is text/xml, application/xml, application/soap+xml, or another *+xml type,
    http.body JSONSelection is serialized with fast-xml-parser (FXP object shape: attributes,
    innerText) instead of JSON.stringify. XML responses are parsed back to that object shape before
    selection runs.
  - Authors include soap:Envelope / soap:Body themselves (quoted keys for colons). Mesh does not
    auto-wrap envelopes. SOAPAction remains a normal HTTP header.

  ### Migration

  ```graphql
  # Before: @soap fields + transport-soap
  # After
  type Query {
    person(id: ID!): Person
      @connect(
        http: {
          POST: "/PersonService"
          headers: [
            { name: "Content-Type", value: "text/xml" }
            { name: "SOAPAction", value: "getPerson" }
          ]
          body: """
          $({
            "soap:Envelope": {
              "soap:Body": { "getPerson": { "id": $args.id } }
            }
          })
          """
        }
        selection: "soap:Envelope.soap:Body.getPersonResponse { id name }"
      )
  }
  ```

  Replace @graphql-mesh/transport-soap with @graphql-mesh/transport-connect and regenerate composed
  SDL.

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

- [#10068](https://github.com/ardatan/graphql-mesh/pull/10068)
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f)
  Thanks [@ardatan](https://github.com/ardatan)! - GraphQL 16 and 17 compatibility across Mesh
  loaders, mergers, and transports

  ### Why

  Yoga 6 and GraphQL Tools support GraphQL 16 and 17. Mesh needed one CI matrix and runtime fixes so
  printed schemas, mergers, Connectors, and Federation entity fields work on both majors.

  ### What changed
  - CI dual GraphQL 16/17 matrix (yarn match-graphql). Printed-schema Jest snapshots are
    canonicalized so one snap file works on both majors.
  - Stitching merger re-marks the unified schema assumeValid after stitchSchemas (extendSchema
    clears the flag).
  - Connect transport wires coerceOutputValue / coerceInputValue for @regexp / @length / Date
    scalars and reads variableValues.coerced for OData $expand options.
  - JSON Schema / OpenAPI coerce numeric enum defaults to enum keys and drop empty-string URL/email
    defaults so GraphQL 17 printing does not throw.
  - Naming-convention preserves Apollo Connectors types/fields and rewrites enum argument defaults
    for GraphQL 17's default.literal shape.
  - schema.extensions (Connectors @source / @link) are preserved when extending or stitching schemas
    under GraphQL 16.
  - Federation Query._entities is installed by rebuilding the Query type so fields are real
    GraphQLField instances (toConfig), instead of assigning plain objects into getFields().

  ### Migration

  No consumer config change for the common path. If you pin graphql, keep ^16 or ^17 as required by
  the Mesh peer range after the platform release.

- [#10068](https://github.com/ardatan/graphql-mesh/pull/10068)
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f)
  Thanks [@ardatan](https://github.com/ardatan)! - Thrift IDL loaders emit @thrift__rpc by default,
  with optional Connect JSON and ignoreErrorResponses

  ### Why

  Thrift used older annotation names (@fieldTypeMap / @thrift__method / topTypeMap /
  clientAnnotations) and ignoreExceptions, which did not match other Mesh protocol loaders.

  ### What changed
  - Breaking: @fieldTypeMap / @thrift__method / topTypeMap / clientAnnotations are removed (no
    dual-read). Regenerate composed SDL.
  - Default: binary HTTP Thrift via slim @transport plus per-field @thrift__rpc (compact args /
    selection).
  - Opt-in protocol: 'json' emits Federation @source / @connect (TJSON) for Hive and Apollo Router.
  - Loader option ignoreExceptions is renamed to ignoreErrorResponses (same polarity, default true,
    no alias).

  ### Migration

  ```ts
  // Before
  {
    ignoreExceptions: false
  }

  // After
  {
    ignoreErrorResponses: false
  }
  ```

  Recompose after upgrade. Use protocol: 'json' only when Connectors/TJSON is required.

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
  - @graphql-mesh/types@0.108.0
  - @graphql-mesh/utils@0.108.0
  - @graphql-mesh/json-selection@0.1.0
  - @graphql-mesh/string-interpolation@0.6.0
  - json-machete@0.98.0
  - @graphql-mesh/cross-helpers@0.4.19
  - @graphql-mesh/transport-common@2.0.1

## 0.12.4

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
  [`4b92af0`](https://github.com/ardatan/graphql-mesh/commit/4b92af01c10d1d746dfb1623491282c169e03248)]:
  - @graphql-mesh/cross-helpers@0.4.18
  - @graphql-mesh/types@0.107.3
  - @graphql-mesh/utils@0.107.3

## 0.12.3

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
  [`58d3ab4`](https://github.com/ardatan/graphql-mesh/commit/58d3ab475a455ba4c924e07add6859b388783474),
  [`3bdb714`](https://github.com/ardatan/graphql-mesh/commit/3bdb7143f11aba6e2855d7c1cc479d8fe749798c)]:
  - @graphql-mesh/cross-helpers@0.4.17
  - @graphql-mesh/types@0.107.2
  - @graphql-mesh/utils@0.107.2

## 0.12.2

### Patch Changes

- [#9653](https://github.com/ardatan/graphql-mesh/pull/9653)
  [`d6ba079`](https://github.com/ardatan/graphql-mesh/commit/d6ba0791d108c6b81cbf6adb4b85a83479fc91ca)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency [`qs@^6.16.0` ↗︎](https://www.npmjs.com/package/qs/v/6.16.0) (from `^6.15.3`,
    in `dependencies`)

## 0.12.1

### Patch Changes

- Updated dependencies
  [[`c7f0f3f`](https://github.com/ardatan/graphql-mesh/commit/c7f0f3f264a2f50d2b949b1bff2c8af44b38465d),
  [`c7f0f3f`](https://github.com/ardatan/graphql-mesh/commit/c7f0f3f264a2f50d2b949b1bff2c8af44b38465d)]:
  - @graphql-mesh/types@0.107.1
  - @graphql-mesh/utils@0.107.1

## 0.12.0

### Patch Changes

- Updated dependencies
  [[`ab73b38`](https://github.com/ardatan/graphql-mesh/commit/ab73b383c4ef294891dda6c9c8598a9651494762),
  [`51b15f4`](https://github.com/ardatan/graphql-mesh/commit/51b15f445e07c8f8d892e0a21f0ae5b638ada74e)]:
  - @graphql-mesh/types@0.107.0
  - @graphql-mesh/utils@0.107.0

## 0.11.0

### Patch Changes

- [#9611](https://github.com/ardatan/graphql-mesh/pull/9611)
  [`cb846cb`](https://github.com/ardatan/graphql-mesh/commit/cb846cb178c7c5b8f8600ad9f23d12cb5092701c)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-mesh/transport-common@^1.0.20` ↗︎](https://www.npmjs.com/package/@graphql-mesh/transport-common/v/1.0.20)
    (from `^1.0.19`, in `dependencies`)
- Updated dependencies
  [[`a7cbeef`](https://github.com/ardatan/graphql-mesh/commit/a7cbeef58ddea00c8f55630f943bbe8ea19bba26),
  [`e148b13`](https://github.com/ardatan/graphql-mesh/commit/e148b13d083683ed0f2589b23b8174b87a48d78e),
  [`07c7b8e`](https://github.com/ardatan/graphql-mesh/commit/07c7b8eb16138131aaa08e56adf577528874cc40)]:
  - @graphql-mesh/utils@0.106.0
  - @graphql-mesh/types@0.106.0

## 0.10.1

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
  [[`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08),
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08),
  [`096ed33`](https://github.com/ardatan/graphql-mesh/commit/096ed338832c305aa88ccb2d154c1270d05e4b08)]:
  - @graphql-mesh/cross-helpers@0.4.16
  - @graphql-mesh/types@0.105.1
  - @graphql-mesh/utils@0.105.1

## 0.10.0

### Patch Changes

- Updated dependencies
  [[`b7def27`](https://github.com/ardatan/graphql-mesh/commit/b7def2769c68ce62b3c54c1b7282c3941715f94f)]:
  - @graphql-mesh/types@0.105.0
  - @graphql-mesh/utils@0.105.0

## 0.9.41

### Patch Changes

- [#9465](https://github.com/ardatan/graphql-mesh/pull/9465)
  [`eece882`](https://github.com/ardatan/graphql-mesh/commit/eece8825bacc70210ca0b9d88b91da4ab7ae5cf9)
  Thanks [@zcag](https://github.com/zcag)! - dependencies updates:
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
    [`@graphql-tools/utils@^11.1.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.1.1)
    (from `^11.1.0`, in `dependencies`)
  - Updated dependency [`qs@^6.15.3` ↗︎](https://www.npmjs.com/package/qs/v/6.15.3) (from `^6.15.1`,
    in `dependencies`)

- [#9529](https://github.com/ardatan/graphql-mesh/pull/9529)
  [`aacbb2e`](https://github.com/ardatan/graphql-mesh/commit/aacbb2e73e8e312171f061f6c939bc67ab0d242f)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`qs@^6.15.3` ↗︎](https://www.npmjs.com/package/qs/v/6.15.3) (from `^6.15.2`,
    in `dependencies`)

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
  [`4c56adc`](https://github.com/ardatan/graphql-mesh/commit/4c56adc1bcc5d4179444b56d9ce2d46de6b81c91)]:
  - @graphql-mesh/cross-helpers@0.4.15
  - @graphql-mesh/string-interpolation@0.5.18
  - @graphql-mesh/types@0.104.30
  - @graphql-mesh/utils@0.104.38

## 0.9.40

### Patch Changes

- [#9497](https://github.com/ardatan/graphql-mesh/pull/9497)
  [`c5aff34`](https://github.com/ardatan/graphql-mesh/commit/c5aff3416044c8deffb797edd37e079a3aa804ce)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`qs@^6.15.2` ↗︎](https://www.npmjs.com/package/qs/v/6.15.2) (from `^6.15.1`,
    in `dependencies`)
- Updated dependencies
  [[`06c0dee`](https://github.com/ardatan/graphql-mesh/commit/06c0deed78c53a092b423a8ca360515105127d10),
  [`1da4b45`](https://github.com/ardatan/graphql-mesh/commit/1da4b4592fb8611c90004419a4362fefac51d63f),
  [`fa18e2d`](https://github.com/ardatan/graphql-mesh/commit/fa18e2dcb672c844274c6a0bef62a2f548402cfa),
  [`1da4b45`](https://github.com/ardatan/graphql-mesh/commit/1da4b4592fb8611c90004419a4362fefac51d63f),
  [`fa18e2d`](https://github.com/ardatan/graphql-mesh/commit/fa18e2dcb672c844274c6a0bef62a2f548402cfa),
  [`7cfc2a0`](https://github.com/ardatan/graphql-mesh/commit/7cfc2a0a04407313b464420851ebee0a40bbc2d3)]:
  - @graphql-mesh/string-interpolation@0.5.17
  - @graphql-mesh/types@0.104.29
  - @graphql-mesh/utils@0.104.37

## 0.9.39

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

- [#9436](https://github.com/ardatan/graphql-mesh/pull/9436)
  [`e6a25d2`](https://github.com/ardatan/graphql-mesh/commit/e6a25d24937d91d2543b8801499bbfc3fc30e43b)
  Thanks [@ardatan](https://github.com/ardatan)! - Handle DateTime values correctly in string
  interpolation on HTTP headers and URI paths

- Updated dependencies
  [[`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4),
  [`8c7b764`](https://github.com/ardatan/graphql-mesh/commit/8c7b764dbd84356244f6e84dc36b7a3c1fc37a71),
  [`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4),
  [`8c7b764`](https://github.com/ardatan/graphql-mesh/commit/8c7b764dbd84356244f6e84dc36b7a3c1fc37a71),
  [`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4),
  [`6943e28`](https://github.com/ardatan/graphql-mesh/commit/6943e284f107bfb2f3cd958258a6f5402a366ab4)]:
  - @graphql-mesh/cross-helpers@0.4.14
  - @graphql-mesh/types@0.104.28
  - @graphql-mesh/utils@0.104.36

## 0.9.38

### Patch Changes

- [#9406](https://github.com/ardatan/graphql-mesh/pull/9406)
  [`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^11.0.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.0.1)
    (from `^11.0.0`, in `dependencies`)

- [#9408](https://github.com/ardatan/graphql-mesh/pull/9408)
  [`e322e3b`](https://github.com/ardatan/graphql-mesh/commit/e322e3bddfaec9752ee2ae1e05c6568e45e2263d)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`qs@^6.15.1` ↗︎](https://www.npmjs.com/package/qs/v/6.15.1) (from `^6.14.2`,
    in `dependencies`)
- Updated dependencies
  [[`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5),
  [`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5),
  [`af31a59`](https://github.com/ardatan/graphql-mesh/commit/af31a59b2aaa7aabda3ea566e0c0c063b98c87c5)]:
  - @graphql-mesh/cross-helpers@0.4.13
  - @graphql-mesh/types@0.104.27
  - @graphql-mesh/utils@0.104.35

## 0.9.37

### Patch Changes

- [#9365](https://github.com/ardatan/graphql-mesh/pull/9365)
  [`f6d57a2`](https://github.com/ardatan/graphql-mesh/commit/f6d57a2e4a38dafb35fcff809445878803958409)
  Thanks [@ardatan](https://github.com/ardatan)! - Respect empty strings for dynamic headers

  When an operation header as `"x-custom-header": "{args.myArg}"` is defined, if `myArg` is `""`,
  then the header value should also be `""` not `null`.

- Updated dependencies
  [[`95a2d10`](https://github.com/ardatan/graphql-mesh/commit/95a2d10aa98bf5818debb7e1a21d493cea6dada2),
  [`95a2d10`](https://github.com/ardatan/graphql-mesh/commit/95a2d10aa98bf5818debb7e1a21d493cea6dada2)]:
  - @graphql-mesh/types@0.104.26
  - @graphql-mesh/utils@0.104.34

## 0.9.36

### Patch Changes

- Updated dependencies
  [[`46d8eed`](https://github.com/ardatan/graphql-mesh/commit/46d8eed3af7a7531e744da1d6b3449c332e3abb1)]:
  - @graphql-mesh/utils@0.104.33

## 0.9.35

### Patch Changes

- Updated dependencies
  [[`94fbfbd`](https://github.com/ardatan/graphql-mesh/commit/94fbfbd41d56cfba3d11a7c3dc21b200a1f89069)]:
  - @graphql-mesh/string-interpolation@0.5.16
  - @graphql-mesh/utils@0.104.32

## 0.9.34

### Patch Changes

- Updated dependencies
  [[`339c32c`](https://github.com/ardatan/graphql-mesh/commit/339c32c44b5dfbc810c0cf3455b2ff068b5c5b00)]:
  - @graphql-mesh/string-interpolation@0.5.15
  - @graphql-mesh/utils@0.104.31

## 0.9.33

### Patch Changes

- Updated dependencies
  [[`3ad6a00`](https://github.com/ardatan/graphql-mesh/commit/3ad6a005a9daa1f93a4286dc3d240acd1059f53f)]:
  - @graphql-mesh/string-interpolation@0.5.14
  - @graphql-mesh/utils@0.104.30

## 0.9.32

### Patch Changes

- Updated dependencies
  [[`13af2ff`](https://github.com/ardatan/graphql-mesh/commit/13af2ff997cc63953ff50198d1851f8b7101c292)]:
  - @graphql-mesh/string-interpolation@0.5.13
  - @graphql-mesh/utils@0.104.29

## 0.9.31

### Patch Changes

- Updated dependencies
  [[`300aea0`](https://github.com/ardatan/graphql-mesh/commit/300aea0f32edb9da7a13562fbec35bf31fb40a91),
  [`300aea0`](https://github.com/ardatan/graphql-mesh/commit/300aea0f32edb9da7a13562fbec35bf31fb40a91)]:
  - @graphql-mesh/types@0.104.25
  - @graphql-mesh/utils@0.104.28

## 0.9.30

### Patch Changes

- Updated dependencies
  [[`2c80833`](https://github.com/ardatan/graphql-mesh/commit/2c80833a1a11531aa37d35f9e64d9e97e1c6d728),
  [`2c80833`](https://github.com/ardatan/graphql-mesh/commit/2c80833a1a11531aa37d35f9e64d9e97e1c6d728)]:
  - @graphql-mesh/types@0.104.24
  - @graphql-mesh/utils@0.104.27

## 0.9.29

### Patch Changes

- Updated dependencies
  [[`5d38d11`](https://github.com/ardatan/graphql-mesh/commit/5d38d11174172e27f3f0fd7588a83d481117d96c)]:
  - @graphql-mesh/string-interpolation@0.5.12
  - @graphql-mesh/utils@0.104.26

## 0.9.28

### Patch Changes

- Updated dependencies
  [[`4f81520`](https://github.com/ardatan/graphql-mesh/commit/4f815200bde9abc509e6ce94a755b4eda333a112)]:
  - @graphql-mesh/types@0.104.23
  - @graphql-mesh/utils@0.104.25

## 0.9.27

### Patch Changes

- [#9267](https://github.com/ardatan/graphql-mesh/pull/9267)
  [`0664ddb`](https://github.com/ardatan/graphql-mesh/commit/0664ddba78476e90f38560b55fcb88410cdfa72d)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-mesh/transport-common@^1.0.15` ↗︎](https://www.npmjs.com/package/@graphql-mesh/transport-common/v/1.0.15)
    (from `^1.0.14`, in `dependencies`)

## 0.9.26

### Patch Changes

- Updated dependencies
  [[`a442cbe`](https://github.com/ardatan/graphql-mesh/commit/a442cbe66898dcc5ddb2451e268176fa4cd97633),
  [`a442cbe`](https://github.com/ardatan/graphql-mesh/commit/a442cbe66898dcc5ddb2451e268176fa4cd97633),
  [`080aca9`](https://github.com/ardatan/graphql-mesh/commit/080aca90b3d102791d01ee4d3a9405dacadb06da)]:
  - @graphql-mesh/types@0.104.22
  - @graphql-mesh/utils@0.104.24

## 0.9.25

### Patch Changes

- [#9225](https://github.com/ardatan/graphql-mesh/pull/9225)
  [`ce55a45`](https://github.com/ardatan/graphql-mesh/commit/ce55a454c6a66f25b4f32a5e874cd6053a476da2)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`qs@^6.14.2` ↗︎](https://www.npmjs.com/package/qs/v/6.14.2) (from `^6.14.1`,
    in `dependencies`)
- Updated dependencies
  [[`d213cd9`](https://github.com/ardatan/graphql-mesh/commit/d213cd912412c65602120243094795c9a1b5a28e),
  [`d213cd9`](https://github.com/ardatan/graphql-mesh/commit/d213cd912412c65602120243094795c9a1b5a28e)]:
  - @graphql-mesh/types@0.104.21
  - @graphql-mesh/utils@0.104.23

## 0.9.24

### Patch Changes

- Updated dependencies
  [[`6c65df7`](https://github.com/ardatan/graphql-mesh/commit/6c65df7a99baf36f6c5d07d2bcd14fa2166b4909),
  [`6c65df7`](https://github.com/ardatan/graphql-mesh/commit/6c65df7a99baf36f6c5d07d2bcd14fa2166b4909),
  [`6e3779c`](https://github.com/ardatan/graphql-mesh/commit/6e3779c7672c582e7a53779669300d0f3c8c5d95)]:
  - @graphql-mesh/types@0.104.20
  - @graphql-mesh/utils@0.104.22

## 0.9.23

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
  - @graphql-mesh/utils@0.104.21

## 0.9.22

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
  [[`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`3f91b5a`](https://github.com/ardatan/graphql-mesh/commit/3f91b5a5ca6dcb470e0e3897dd96c607f6e358c8),
  [`c219668`](https://github.com/ardatan/graphql-mesh/commit/c219668be72a56f0400a3086fe5144604b7ae948),
  [`3f91b5a`](https://github.com/ardatan/graphql-mesh/commit/3f91b5a5ca6dcb470e0e3897dd96c607f6e358c8)]:
  - @graphql-mesh/cross-helpers@0.4.12
  - @graphql-mesh/types@0.104.19
  - @graphql-mesh/utils@0.104.20

## 0.9.21

### Patch Changes

- Updated dependencies
  [[`30e8e32`](https://github.com/ardatan/graphql-mesh/commit/30e8e324ca3e011530c3d6f61856f6dd69b582e9)]:
  - @graphql-mesh/string-interpolation@0.5.10
  - @graphql-mesh/utils@0.104.19

## 0.9.20

### Patch Changes

- [#9108](https://github.com/ardatan/graphql-mesh/pull/9108)
  [`0a2a0bc`](https://github.com/ardatan/graphql-mesh/commit/0a2a0bc053c7f6ede3fa33bc1d4f751b0b6422f5)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`qs@^6.14.1` ↗︎](https://www.npmjs.com/package/qs/v/6.14.1) (from `^6.14.0`,
    in `dependencies`)

## 0.9.19

### Patch Changes

- [#9027](https://github.com/ardatan/graphql-mesh/pull/9027)
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.11.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.11.0)
    (from `^10.8.0`, in `dependencies`)
- Updated dependencies
  [[`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2),
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2),
  [`72c443c`](https://github.com/ardatan/graphql-mesh/commit/72c443c0a2246c1573c72522d5ee7b6955f515d2)]:
  - @graphql-mesh/cross-helpers@0.4.11
  - @graphql-mesh/types@0.104.18
  - @graphql-mesh/utils@0.104.18

## 0.9.18

### Patch Changes

- Updated dependencies
  [[`3987b80`](https://github.com/ardatan/graphql-mesh/commit/3987b80a7e8bbeb3fc65360ac6d4a96587cdb4e6),
  [`3987b80`](https://github.com/ardatan/graphql-mesh/commit/3987b80a7e8bbeb3fc65360ac6d4a96587cdb4e6)]:
  - @graphql-mesh/types@0.104.17
  - @graphql-mesh/utils@0.104.17

## 0.9.17

### Patch Changes

- Updated dependencies
  [[`bb42d37`](https://github.com/ardatan/graphql-mesh/commit/bb42d37196e37c18289699db1a57aa3efd9a8a88),
  [`bb42d37`](https://github.com/ardatan/graphql-mesh/commit/bb42d37196e37c18289699db1a57aa3efd9a8a88)]:
  - @graphql-mesh/types@0.104.16
  - @graphql-mesh/utils@0.104.16

## 0.9.16

### Patch Changes

- Updated dependencies
  [[`b077f20`](https://github.com/ardatan/graphql-mesh/commit/b077f2014379934deee9803adbed754926550098)]:
  - @graphql-mesh/types@0.104.15
  - @graphql-mesh/utils@0.104.15

## 0.9.15

### Patch Changes

- Updated dependencies
  [[`1db3c6b`](https://github.com/ardatan/graphql-mesh/commit/1db3c6bc7e1b88e246b4e27562072312ea2bd266)]:
  - @graphql-mesh/types@0.104.14
  - @graphql-mesh/utils@0.104.14

## 0.9.14

### Patch Changes

- [#8745](https://github.com/ardatan/graphql-mesh/pull/8745)
  [`dfc6bc1`](https://github.com/ardatan/graphql-mesh/commit/dfc6bc10769092e6e44bf93a516f8d4e3dd1c681)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-mesh/transport-common@^1.0.0` ↗︎](https://www.npmjs.com/package/@graphql-mesh/transport-common/v/1.0.0)
    (from `^0.7.13`, in `dependencies`)

- [#8750](https://github.com/ardatan/graphql-mesh/pull/8750)
  [`fe4ed3b`](https://github.com/ardatan/graphql-mesh/commit/fe4ed3beca313377505f6f405a6de4797b1a0d46)
  Thanks [@Samze](https://github.com/Samze)! - Fix Union type error handling when no error type is
  present (e.g. `ignoreErrorResponses: true`) is used

- Updated dependencies
  [[`f7ce86c`](https://github.com/ardatan/graphql-mesh/commit/f7ce86c86a170dc62ac88caea4a6ad6979249571),
  [`dfc6bc1`](https://github.com/ardatan/graphql-mesh/commit/dfc6bc10769092e6e44bf93a516f8d4e3dd1c681),
  [`dfc6bc1`](https://github.com/ardatan/graphql-mesh/commit/dfc6bc10769092e6e44bf93a516f8d4e3dd1c681),
  [`865b000`](https://github.com/ardatan/graphql-mesh/commit/865b000024850b1d98fe39244e8eb432e4c04d38)]:
  - @graphql-mesh/string-interpolation@0.5.9
  - @graphql-mesh/types@0.104.13
  - @graphql-mesh/utils@0.104.13

## 0.9.13

### Patch Changes

- [#8747](https://github.com/ardatan/graphql-mesh/pull/8747)
  [`ffec6e7`](https://github.com/ardatan/graphql-mesh/commit/ffec6e7ae007b7019a895d4dbee79177a4a0a13e)
  Thanks [@ardatan](https://github.com/ardatan)! - Export PubSub resolver factory

- Updated dependencies
  [[`ffec6e7`](https://github.com/ardatan/graphql-mesh/commit/ffec6e7ae007b7019a895d4dbee79177a4a0a13e)]:
  - @graphql-mesh/utils@0.104.12
  - @graphql-mesh/types@0.104.12

## 0.9.12

### Patch Changes

- Updated dependencies
  [[`d61faf0`](https://github.com/ardatan/graphql-mesh/commit/d61faf0370969cbd83acf04f4ca2f1c9253cc0e7)]:
  - @graphql-mesh/utils@0.104.11
  - @graphql-mesh/types@0.104.11

## 0.9.11

### Patch Changes

- Updated dependencies
  [[`7852ccd`](https://github.com/ardatan/graphql-mesh/commit/7852ccde178e590740d533fcfc29dd1f74a91859),
  [`7852ccd`](https://github.com/ardatan/graphql-mesh/commit/7852ccde178e590740d533fcfc29dd1f74a91859)]:
  - @graphql-mesh/utils@0.104.10
  - @graphql-mesh/types@0.104.10

## 0.9.10

### Patch Changes

- Updated dependencies
  [[`0c18fe1`](https://github.com/ardatan/graphql-mesh/commit/0c18fe12b1d92af006e945b19e9207cb16a1ee7e)]:
  - @graphql-mesh/types@0.104.9
  - @graphql-mesh/utils@0.104.9

## 0.9.9

### Patch Changes

- [#8716](https://github.com/ardatan/graphql-mesh/pull/8716)
  [`fb6e935`](https://github.com/ardatan/graphql-mesh/commit/fb6e935c059d1508f60c7e1105df865a76aeec07)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - Accept and support the upcoming and improved
  `HivePubSub` from `@graphql-hive/pubsub`

- Updated dependencies
  [[`fb6e935`](https://github.com/ardatan/graphql-mesh/commit/fb6e935c059d1508f60c7e1105df865a76aeec07),
  [`fb6e935`](https://github.com/ardatan/graphql-mesh/commit/fb6e935c059d1508f60c7e1105df865a76aeec07),
  [`fb6e935`](https://github.com/ardatan/graphql-mesh/commit/fb6e935c059d1508f60c7e1105df865a76aeec07)]:
  - @graphql-mesh/types@0.104.8
  - @graphql-mesh/utils@0.104.8

## 0.9.8

### Patch Changes

- Updated dependencies
  [[`c37c23b`](https://github.com/ardatan/graphql-mesh/commit/c37c23bae7f95ea4580b66c57c7e160a485614cf)]:
  - @graphql-mesh/types@0.104.7
  - @graphql-mesh/utils@0.104.7

## 0.9.7

### Patch Changes

- Updated dependencies
  [[`e2666bc`](https://github.com/ardatan/graphql-mesh/commit/e2666bc151e63f319fe65d2f3e18bdfe1e305b2a)]:
  - @graphql-mesh/utils@0.104.6
  - @graphql-mesh/types@0.104.6

## 0.9.6

### Patch Changes

- Updated dependencies
  [[`9d61d75`](https://github.com/ardatan/graphql-mesh/commit/9d61d75c462a577b5fa4fe3285370abb6ea064c8)]:
  - @graphql-mesh/utils@0.104.5
  - @graphql-mesh/types@0.104.5

## 0.9.5

### Patch Changes

- Updated dependencies
  [[`6b4c546`](https://github.com/ardatan/graphql-mesh/commit/6b4c5467285d502940316eb430c292e52fb928f2)]:
  - @graphql-mesh/types@0.104.4
  - @graphql-mesh/utils@0.104.4

## 0.9.4

### Patch Changes

- [#8615](https://github.com/ardatan/graphql-mesh/pull/8615)
  [`0af3d0c`](https://github.com/ardatan/graphql-mesh/commit/0af3d0c77a0226b4f2339ba46012b3e00c13e65c)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - dependencies updates:
  - Updated dependency
    [`@whatwg-node/fetch@^0.10.6` ↗︎](https://www.npmjs.com/package/@whatwg-node/fetch/v/0.10.6)
    (from `^0.10.4`, in `dependencies`)

- [#8615](https://github.com/ardatan/graphql-mesh/pull/8615)
  [`0af3d0c`](https://github.com/ardatan/graphql-mesh/commit/0af3d0c77a0226b4f2339ba46012b3e00c13e65c)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - Update graphql-yoga and whatwg-node packages

  In light of https://github.com/ardatan/whatwg-node/pull/2305. Please upgrade as soon as possible!

- Updated dependencies
  [[`0af3d0c`](https://github.com/ardatan/graphql-mesh/commit/0af3d0c77a0226b4f2339ba46012b3e00c13e65c),
  [`0af3d0c`](https://github.com/ardatan/graphql-mesh/commit/0af3d0c77a0226b4f2339ba46012b3e00c13e65c)]:
  - @graphql-mesh/utils@0.104.3
  - @graphql-mesh/types@0.104.3

## 0.9.3

### Patch Changes

- Updated dependencies
  [[`1b5d072`](https://github.com/ardatan/graphql-mesh/commit/1b5d07211e2e67bc939f1def3d19c45a7a4eb28b)]:
  - @graphql-mesh/utils@0.104.2
  - @graphql-mesh/types@0.104.2

## 0.9.2

### Patch Changes

- [`1577309`](https://github.com/ardatan/graphql-mesh/commit/15773097b19948d8634df98031700ef8866be533)
  Thanks [@ardatan](https://github.com/ardatan)! - Align upstream error extensions to show subgraph
  correctly in the upstream error extensions

## 0.9.1

### Patch Changes

- Updated dependencies
  [[`b6c083c`](https://github.com/ardatan/graphql-mesh/commit/b6c083ce9e9305874cf847246fefda3fe068e8b4),
  [`f416982`](https://github.com/ardatan/graphql-mesh/commit/f4169823bce2abf093bd53249d1d1208ea459a5d)]:
  - @graphql-mesh/utils@0.104.1
  - @graphql-mesh/types@0.104.1

## 0.9.0

### Patch Changes

- Updated dependencies
  [[`4528794`](https://github.com/ardatan/graphql-mesh/commit/45287948dbfbe07c3f60f9c36253099c549207d9),
  [`4528794`](https://github.com/ardatan/graphql-mesh/commit/45287948dbfbe07c3f60f9c36253099c549207d9)]:
  - @graphql-mesh/utils@0.104.0
  - @graphql-mesh/types@0.104.0

## 0.8.23

### Patch Changes

- Updated dependencies
  [[`903124f`](https://github.com/ardatan/graphql-mesh/commit/903124f8245a518aac50ef8d0eff2fef01a206f2)]:
  - @graphql-mesh/utils@0.103.21
  - @graphql-mesh/types@0.103.21

## 0.8.22

### Patch Changes

- Updated dependencies
  [[`3f5e0a1`](https://github.com/ardatan/graphql-mesh/commit/3f5e0a13c8a07bd68ec19e4da94f34030cc7d3dc)]:
  - @graphql-mesh/utils@0.103.20
  - @graphql-mesh/types@0.103.20

## 0.8.21

### Patch Changes

- Updated dependencies
  [[`d9cf1d3`](https://github.com/ardatan/graphql-mesh/commit/d9cf1d389c6d685a9d6cc50ff4be03380fd085f1)]:
  - @graphql-mesh/types@0.103.19
  - @graphql-mesh/utils@0.103.19

## 0.8.20

### Patch Changes

- [#8409](https://github.com/ardatan/graphql-mesh/pull/8409)
  [`ab0863b`](https://github.com/ardatan/graphql-mesh/commit/ab0863ba367552e4b1ced1063ae7cb3a5f81b3b2)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@whatwg-node/fetch@^0.10.4` ↗︎](https://www.npmjs.com/package/@whatwg-node/fetch/v/0.10.4)
    (from `^0.9.15 || ^0.10.0`, in `dependencies`)
- Updated dependencies
  [[`ab0863b`](https://github.com/ardatan/graphql-mesh/commit/ab0863ba367552e4b1ced1063ae7cb3a5f81b3b2)]:
  - @graphql-mesh/utils@0.103.18
  - @graphql-mesh/types@0.103.18

## 0.8.19

### Patch Changes

- Updated dependencies
  [[`eee582a`](https://github.com/ardatan/graphql-mesh/commit/eee582a4cf78d8f7b0e303b522e6a97bd0ad4f2a)]:
  - @graphql-mesh/utils@0.103.17
  - @graphql-mesh/types@0.103.17

## 0.8.18

### Patch Changes

- [#8375](https://github.com/ardatan/graphql-mesh/pull/8375)
  [`b44f8b7`](https://github.com/ardatan/graphql-mesh/commit/b44f8b7a413c8adb213b22fb8a243ca6aa06d2bd)
  Thanks [@ardatan](https://github.com/ardatan)! - More clear key-value pairs in the logs

- Updated dependencies
  [[`b44f8b7`](https://github.com/ardatan/graphql-mesh/commit/b44f8b7a413c8adb213b22fb8a243ca6aa06d2bd)]:
  - @graphql-mesh/types@0.103.16
  - @graphql-mesh/utils@0.103.16

## 0.8.17

### Patch Changes

- Updated dependencies
  [[`b5c05c4`](https://github.com/ardatan/graphql-mesh/commit/b5c05c4c5862525c76d69e8c166e71378f69bda0)]:
  - @graphql-mesh/types@0.103.15
  - @graphql-mesh/utils@0.103.15

## 0.8.16

### Patch Changes

- Updated dependencies
  [[`fc44a1e`](https://github.com/ardatan/graphql-mesh/commit/fc44a1e66c8bc8f27dc7e5e642031d17d75c0db8)]:
  - @graphql-mesh/types@0.103.14
  - @graphql-mesh/utils@0.103.14

## 0.8.15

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
  [`ce5e094`](https://github.com/ardatan/graphql-mesh/commit/ce5e0941e5a9445a0844d7225cf950a813011e9a)]:
  - @graphql-mesh/cross-helpers@0.4.10
  - @graphql-mesh/types@0.103.13
  - @graphql-mesh/utils@0.103.13

## 0.8.14

### Patch Changes

- [#8351](https://github.com/ardatan/graphql-mesh/pull/8351)
  [`0b6ee9c`](https://github.com/ardatan/graphql-mesh/commit/0b6ee9c8c7ba985269ff58d3a667278ce662c46e)
  Thanks [@ardatan](https://github.com/ardatan)! - Use `@whatwg-node/fetch` when the transport
  context doesn't have one

## 0.8.13

### Patch Changes

- Updated dependencies
  [[`5180b06`](https://github.com/ardatan/graphql-mesh/commit/5180b068568042e764558a19194b8bae69354fe2),
  [`c54e361`](https://github.com/ardatan/graphql-mesh/commit/c54e36110256541e03380b0d537085848169116b),
  [`78c202e`](https://github.com/ardatan/graphql-mesh/commit/78c202ef8824607e27de1dcc5076c82a02ef86cd)]:
  - @graphql-mesh/utils@0.103.12
  - @graphql-mesh/types@0.103.12
  - @graphql-mesh/string-interpolation@0.5.8

## 0.8.12

### Patch Changes

- [#8269](https://github.com/ardatan/graphql-mesh/pull/8269)
  [`2ff45ed`](https://github.com/ardatan/graphql-mesh/commit/2ff45ed06c9d0eb717b619e761a8918c97c1a434)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`qs@6.14.0` ↗︎](https://www.npmjs.com/package/qs/v/6.14.0) (from `6.13.1`, in
    `dependencies`)

- [#8270](https://github.com/ardatan/graphql-mesh/pull/8270)
  [`d3656b6`](https://github.com/ardatan/graphql-mesh/commit/d3656b60fe47c74122e9dfad28273426b07b42ab)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency [`qs@^6.14.0` ↗︎](https://www.npmjs.com/package/qs/v/6.14.0) (from `6.14.0`,
    in `dependencies`)

## 0.8.11

### Patch Changes

- Updated dependencies
  [[`3fc1f3e`](https://github.com/ardatan/graphql-mesh/commit/3fc1f3e046c02107d7fecf367756c7196fbe6ce1),
  [`4011203`](https://github.com/ardatan/graphql-mesh/commit/40112034a2e248eda94883a39a3f8682189f4288)]:
  - @graphql-mesh/types@0.103.11
  - @graphql-mesh/utils@0.103.11

## 0.8.10

### Patch Changes

- Updated dependencies
  [[`b750a41`](https://github.com/ardatan/graphql-mesh/commit/b750a410c082d64a04f21023790f2ff2c46f5eb9)]:
  - @graphql-mesh/utils@0.103.10
  - @graphql-mesh/types@0.103.10

## 0.8.9

### Patch Changes

- Updated dependencies
  [[`10ba2c4`](https://github.com/ardatan/graphql-mesh/commit/10ba2c42549dacff9c4e6be87ee50b608be62ddc)]:
  - @graphql-mesh/utils@0.103.9
  - @graphql-mesh/types@0.103.9

## 0.8.8

### Patch Changes

- Updated dependencies
  [[`93fb364`](https://github.com/ardatan/graphql-mesh/commit/93fb3643d90c52084725d79b586ace8ecd570911)]:
  - @graphql-mesh/utils@0.103.8
  - @graphql-mesh/types@0.103.8

## 0.8.7

### Patch Changes

- [#7961](https://github.com/ardatan/graphql-mesh/pull/7961)
  [`1a7adbf`](https://github.com/ardatan/graphql-mesh/commit/1a7adbf28f126c0fc8ba834f8a7db886f7fba876)
  Thanks [@ardatan](https://github.com/ardatan)! - HATEOAS Support

- Updated dependencies []:
  - @graphql-mesh/types@0.103.7
  - @graphql-mesh/utils@0.103.7

## 0.8.6

### Patch Changes

- [#8092](https://github.com/ardatan/graphql-mesh/pull/8092)
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Added dependency
    [`@graphql-mesh/cross-helpers@^0.4.8` ↗︎](https://www.npmjs.com/package/@graphql-mesh/cross-helpers/v/0.4.8)
    (to `dependencies`)
  - Added dependency
    [`@graphql-mesh/transport-common@^0.7.13` ↗︎](https://www.npmjs.com/package/@graphql-mesh/transport-common/v/0.7.13)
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
  - Added dependency
    [`@whatwg-node/fetch@^0.9.15 || ^0.10.0` ↗︎](https://www.npmjs.com/package/@whatwg-node/fetch/v/0.9.15)
    (to `dependencies`)
  - Added dependency [`tslib@^2.4.0` ↗︎](https://www.npmjs.com/package/tslib/v/2.4.0) (to
    `dependencies`)
  - Removed dependency
    [`@graphql-mesh/cross-helpers@^0.4.8` ↗︎](https://www.npmjs.com/package/@graphql-mesh/cross-helpers/v/0.4.8)
    (from `peerDependencies`)
  - Removed dependency
    [`@graphql-mesh/transport-common@^0.7.13` ↗︎](https://www.npmjs.com/package/@graphql-mesh/transport-common/v/0.7.13)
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
  - Removed dependency
    [`@whatwg-node/fetch@^0.9.15 || ^0.10.0` ↗︎](https://www.npmjs.com/package/@whatwg-node/fetch/v/0.9.15)
    (from `peerDependencies`)
  - Removed dependency [`tslib@^2.4.0` ↗︎](https://www.npmjs.com/package/tslib/v/2.4.0) (from
    `peerDependencies`)
- Updated dependencies
  [[`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9),
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9),
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9),
  [`2ef651a`](https://github.com/ardatan/graphql-mesh/commit/2ef651a8356b560478f1847399bad975a0c3f0b9)]:
  - @graphql-mesh/cross-helpers@0.4.9
  - @graphql-mesh/string-interpolation@0.5.7
  - @graphql-mesh/types@0.103.6
  - @graphql-mesh/utils@0.103.6

## 0.8.5

### Patch Changes

- Updated dependencies
  [[`9f9f6fe`](https://github.com/ardatan/graphql-mesh/commit/9f9f6fe61c74eaa6572866eddd97c348307107a8)]:
  - @graphql-mesh/utils@0.103.5
  - @graphql-mesh/types@0.103.5

## 0.8.4

### Patch Changes

- Updated dependencies
  [[`8fcfe3f`](https://github.com/ardatan/graphql-mesh/commit/8fcfe3f78a0be53e3b474231bfe7ee0594e54f91)]:
  - @graphql-mesh/types@0.103.4
  - @graphql-mesh/utils@0.103.4

## 0.8.3

### Patch Changes

- Updated dependencies
  [[`6360755`](https://github.com/ardatan/graphql-mesh/commit/63607552017ed462c0555ad2e2ec6466c10d7ae4)]:
  - @graphql-mesh/utils@0.103.3
  - @graphql-mesh/types@0.103.3

## 0.8.2

### Patch Changes

- Updated dependencies
  [[`bfd8929`](https://github.com/ardatan/graphql-mesh/commit/bfd89297b0fe4dbdd0fecff8c35c316e874b9a56)]:
  - @graphql-mesh/utils@0.103.2
  - @graphql-mesh/types@0.103.2

## 0.8.1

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
  [`92d3ce1`](https://github.com/ardatan/graphql-mesh/commit/92d3ce10bcfdb1bbf63165f77bdb5acd713c88ac)]:
  - @graphql-mesh/cross-helpers@0.4.8
  - @graphql-mesh/types@0.103.1
  - @graphql-mesh/utils@0.103.1

## 0.8.0

### Patch Changes

- Updated dependencies
  [[`0e49907`](https://github.com/ardatan/graphql-mesh/commit/0e49907cf19d91fe40c28237aa79bd55742b371f),
  [`9873b33`](https://github.com/ardatan/graphql-mesh/commit/9873b33f0cc6c3b3a3c3dc1a0a1cb18c827b8722)]:
  - @graphql-mesh/utils@0.103.0
  - @graphql-mesh/types@0.103.0

## 0.7.15

### Patch Changes

- [#7949](https://github.com/ardatan/graphql-mesh/pull/7949)
  [`10dd636`](https://github.com/ardatan/graphql-mesh/commit/10dd6363c8a8dba762cd3a42c4c5069457a1976b)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`qs@6.13.1` ↗︎](https://www.npmjs.com/package/qs/v/6.13.1) (from `6.13.0`, in
    `dependencies`)

## 0.7.14

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/types@0.102.13
  - @graphql-mesh/utils@0.102.13

## 0.7.13

### Patch Changes

- [#7914](https://github.com/ardatan/graphql-mesh/pull/7914)
  [`eee53b9`](https://github.com/ardatan/graphql-mesh/commit/eee53b9f455653166c39bca627b3261fbefe4eb7)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@whatwg-node/fetch@^0.9.15 || ^0.10.0` ↗︎](https://www.npmjs.com/package/@whatwg-node/fetch/v/0.9.15)
    (from `^0.9.15`, in `peerDependencies`)
- Updated dependencies
  [[`eee53b9`](https://github.com/ardatan/graphql-mesh/commit/eee53b9f455653166c39bca627b3261fbefe4eb7)]:
  - @graphql-mesh/utils@0.102.12
  - @graphql-mesh/types@0.102.12
  - @graphql-mesh/transport-common@0.7.13

## 0.7.12

### Patch Changes

- Updated dependencies
  [[`de41fc2`](https://github.com/ardatan/graphql-mesh/commit/de41fc2932433f8da35b9de9492720e6c8c100af),
  [`de41fc2`](https://github.com/ardatan/graphql-mesh/commit/de41fc2932433f8da35b9de9492720e6c8c100af),
  [`de41fc2`](https://github.com/ardatan/graphql-mesh/commit/de41fc2932433f8da35b9de9492720e6c8c100af)]:
  - @graphql-mesh/transport-common@0.7.12
  - @graphql-mesh/types@0.102.11
  - @graphql-mesh/utils@0.102.11

## 0.7.11

### Patch Changes

- Updated dependencies
  [[`997b81c`](https://github.com/ardatan/graphql-mesh/commit/997b81c8a5d28508057806b4f16eecc5b713cf71),
  [`997b81c`](https://github.com/ardatan/graphql-mesh/commit/997b81c8a5d28508057806b4f16eecc5b713cf71),
  [`997b81c`](https://github.com/ardatan/graphql-mesh/commit/997b81c8a5d28508057806b4f16eecc5b713cf71)]:
  - @graphql-mesh/transport-common@0.7.11
  - @graphql-mesh/types@0.102.10
  - @graphql-mesh/utils@0.102.10

## 0.7.10

### Patch Changes

- Updated dependencies
  [[`fad4d27`](https://github.com/ardatan/graphql-mesh/commit/fad4d27bfebb80a374c2041b86ffab509845effe)]:
  - @graphql-mesh/utils@0.102.9
  - @graphql-mesh/types@0.102.9
  - @graphql-mesh/transport-common@0.7.10

## 0.7.9

### Patch Changes

- Updated dependencies
  [[`518c42c`](https://github.com/ardatan/graphql-mesh/commit/518c42c5a2bee00e224df95c2beb758a28d1323c),
  [`518c42c`](https://github.com/ardatan/graphql-mesh/commit/518c42c5a2bee00e224df95c2beb758a28d1323c),
  [`518c42c`](https://github.com/ardatan/graphql-mesh/commit/518c42c5a2bee00e224df95c2beb758a28d1323c)]:
  - @graphql-mesh/transport-common@0.7.9
  - @graphql-mesh/types@0.102.8
  - @graphql-mesh/utils@0.102.8

## 0.7.8

### Patch Changes

- [#7781](https://github.com/ardatan/graphql-mesh/pull/7781)
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.5.5` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.5.5)
    (from `^10.5.3`, in `peerDependencies`)
- Updated dependencies
  [[`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be),
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be),
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be),
  [`50bf472`](https://github.com/ardatan/graphql-mesh/commit/50bf4723657d27dc196d80407bda40c93aa5c9be)]:
  - @graphql-mesh/cross-helpers@0.4.7
  - @graphql-mesh/transport-common@0.7.8
  - @graphql-mesh/types@0.102.7
  - @graphql-mesh/utils@0.102.7

## 0.7.7

### Patch Changes

- Updated dependencies
  [[`bf588d3`](https://github.com/ardatan/graphql-mesh/commit/bf588d372c0078378aaa24beea2da794af7949e6)]:
  - @graphql-mesh/utils@0.102.6
  - @graphql-mesh/types@0.102.6
  - @graphql-mesh/transport-common@0.7.7

## 0.7.6

### Patch Changes

- Updated dependencies
  [[`3bf14b3`](https://github.com/ardatan/graphql-mesh/commit/3bf14b33ee621cce004a329928b8a04a68218016),
  [`b7f6ebf`](https://github.com/ardatan/graphql-mesh/commit/b7f6ebfa077957c3a1ecad1fed449e972cb09ae0),
  [`0a3e52c`](https://github.com/ardatan/graphql-mesh/commit/0a3e52c2ad2941e7c48f0e80706db41644797c2d)]:
  - @graphql-mesh/utils@0.102.5
  - @graphql-mesh/types@0.102.5
  - @graphql-mesh/transport-common@0.7.6

## 0.7.5

### Patch Changes

- Updated dependencies
  [[`5146df0`](https://github.com/ardatan/graphql-mesh/commit/5146df0fd3313227d5d7df2beb726ca89e13923f)]:
  - @graphql-mesh/transport-common@0.7.5

## 0.7.4

### Patch Changes

- Updated dependencies
  [[`edbc074`](https://github.com/ardatan/graphql-mesh/commit/edbc074523ebc86114bb3342f86b7bcd9268d005),
  [`edbc074`](https://github.com/ardatan/graphql-mesh/commit/edbc074523ebc86114bb3342f86b7bcd9268d005),
  [`edbc074`](https://github.com/ardatan/graphql-mesh/commit/edbc074523ebc86114bb3342f86b7bcd9268d005)]:
  - @graphql-mesh/transport-common@0.7.4
  - @graphql-mesh/types@0.102.4
  - @graphql-mesh/utils@0.102.4

## 0.7.3

### Patch Changes

- Updated dependencies
  [[`14ec31f`](https://github.com/ardatan/graphql-mesh/commit/14ec31f95bc06e9a3d06fae387fc40cc534e01f4),
  [`14ec31f`](https://github.com/ardatan/graphql-mesh/commit/14ec31f95bc06e9a3d06fae387fc40cc534e01f4),
  [`14ec31f`](https://github.com/ardatan/graphql-mesh/commit/14ec31f95bc06e9a3d06fae387fc40cc534e01f4)]:
  - @graphql-mesh/transport-common@0.7.3
  - @graphql-mesh/types@0.102.3
  - @graphql-mesh/utils@0.102.3

## 0.7.2

### Patch Changes

- Updated dependencies
  [[`5d95aad`](https://github.com/ardatan/graphql-mesh/commit/5d95aad185448e8e3a004a08e364f98ee9bbee2a)]:
  - @graphql-mesh/utils@0.102.2
  - @graphql-mesh/types@0.102.2
  - @graphql-mesh/transport-common@0.7.2

## 0.7.1

### Patch Changes

- [#7013](https://github.com/ardatan/graphql-mesh/pull/7013)
  [`60bfc22`](https://github.com/ardatan/graphql-mesh/commit/60bfc2240108af0a599a66451517a146cace879d)
  Thanks [@ardatan](https://github.com/ardatan)! - Introduce a standard Upstream Error Format for
  HTTP-based sources;

  So all sources throw an error will have the extensions in the following format;

  ```json
  {
    "extensions": {
      "request": {
        // The details of the request made to the upstream service
        "endpoint": "https://api.example.com",
        "method": "GET"
      },
      "response": {
        // The details of the HTTP response from the upstream service
        "status": 401,
        "statusText": "Unauthorized",
        "headers": {
          "content-type": "application/json"
        },
        "body": {
          // The raw body returned by the upstream service
          "error-message": "Unauthorized access"
        }
      }
    }
  }
  ```

- Updated dependencies
  [[`e49a7e6`](https://github.com/ardatan/graphql-mesh/commit/e49a7e69475b652a53a0f289a44247e8b7ea96de),
  [`60bfc22`](https://github.com/ardatan/graphql-mesh/commit/60bfc2240108af0a599a66451517a146cace879d)]:
  - @graphql-mesh/utils@0.102.1
  - @graphql-mesh/transport-common@0.7.1
  - @graphql-mesh/types@0.102.1

## 0.7.0

### Patch Changes

- Updated dependencies
  [[`13fa835`](https://github.com/ardatan/graphql-mesh/commit/13fa835036c3671305fc831fa236f110c33d9965),
  [`db41f96`](https://github.com/ardatan/graphql-mesh/commit/db41f96b392de95d5f3aff958df399bf58575373)]:
  - @graphql-mesh/string-interpolation@0.5.6
  - @graphql-mesh/types@0.102.0
  - @graphql-mesh/utils@0.102.0
  - @graphql-mesh/transport-common@0.7.0

## 0.6.2

### Patch Changes

- [#7518](https://github.com/ardatan/graphql-mesh/pull/7518)
  [`b0cdc83`](https://github.com/ardatan/graphql-mesh/commit/b0cdc839699a1dd90d125289b49b75f703cbb18e)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - dependencies updates:
  - Updated dependency
    [`@graphql-mesh/transport-common@^0.6.1` ↗︎](https://www.npmjs.com/package/@graphql-mesh/transport-common/v/0.6.1)
    (from `^0.6.0`, in `peerDependencies`)

## 0.6.1

### Patch Changes

- [#7516](https://github.com/ardatan/graphql-mesh/pull/7516)
  [`67e1062`](https://github.com/ardatan/graphql-mesh/commit/67e10629c70ec553234c1ffc99af4b89ddb31985)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - Transport's kind doesn't need to be typed

- Updated dependencies
  [[`67e1062`](https://github.com/ardatan/graphql-mesh/commit/67e10629c70ec553234c1ffc99af4b89ddb31985)]:
  - @graphql-mesh/transport-common@0.6.1

## 0.6.0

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
  [`d784488`](https://github.com/ardatan/graphql-mesh/commit/d784488dcf04b3b0bf32f386baf8b48e1f20d27e),
  [`190e9ec`](https://github.com/ardatan/graphql-mesh/commit/190e9ece9bc050a0564f3b5292ab5229e63d40a6),
  [`d784488`](https://github.com/ardatan/graphql-mesh/commit/d784488dcf04b3b0bf32f386baf8b48e1f20d27e),
  [`190e9ec`](https://github.com/ardatan/graphql-mesh/commit/190e9ece9bc050a0564f3b5292ab5229e63d40a6),
  [`d784488`](https://github.com/ardatan/graphql-mesh/commit/d784488dcf04b3b0bf32f386baf8b48e1f20d27e),
  [`190e9ec`](https://github.com/ardatan/graphql-mesh/commit/190e9ece9bc050a0564f3b5292ab5229e63d40a6),
  [`d784488`](https://github.com/ardatan/graphql-mesh/commit/d784488dcf04b3b0bf32f386baf8b48e1f20d27e)]:
  - @graphql-mesh/cross-helpers@0.4.6
  - @graphql-mesh/transport-common@0.6.0
  - @graphql-mesh/types@0.101.0
  - @graphql-mesh/utils@0.101.0

## 0.5.0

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
  [`a324c5e`](https://github.com/ardatan/graphql-mesh/commit/a324c5ef300c25dcfa265f3457453b50af0b83e7),
  [`4d1eb28`](https://github.com/ardatan/graphql-mesh/commit/4d1eb285c2b703c5f80473ad0f316004306fac7f),
  [`a324c5e`](https://github.com/ardatan/graphql-mesh/commit/a324c5ef300c25dcfa265f3457453b50af0b83e7)]:
  - @graphql-mesh/cross-helpers@0.4.5
  - @graphql-mesh/transport-common@0.5.0
  - @graphql-mesh/types@0.100.0
  - @graphql-mesh/utils@0.100.0

## 0.4.9

### Patch Changes

- Updated dependencies
  [[`a1bfc49`](https://github.com/ardatan/graphql-mesh/commit/a1bfc492ac3378f22b79a51824407e776b496a84)]:
  - @graphql-mesh/types@0.99.7
  - @graphql-mesh/utils@0.99.7
  - @graphql-mesh/transport-common@0.4.7

## 0.4.8

### Patch Changes

- Updated dependencies
  [[`6c67e77`](https://github.com/ardatan/graphql-mesh/commit/6c67e77d3c308615a733577293ecb6dd55793aeb),
  [`6c67e77`](https://github.com/ardatan/graphql-mesh/commit/6c67e77d3c308615a733577293ecb6dd55793aeb),
  [`6c67e77`](https://github.com/ardatan/graphql-mesh/commit/6c67e77d3c308615a733577293ecb6dd55793aeb),
  [`6c67e77`](https://github.com/ardatan/graphql-mesh/commit/6c67e77d3c308615a733577293ecb6dd55793aeb),
  [`6c67e77`](https://github.com/ardatan/graphql-mesh/commit/6c67e77d3c308615a733577293ecb6dd55793aeb)]:
  - @graphql-mesh/transport-common@0.4.6
  - @graphql-mesh/types@0.99.6
  - @graphql-mesh/utils@0.99.6

## 0.4.7

### Patch Changes

- [#7444](https://github.com/ardatan/graphql-mesh/pull/7444)
  [`a4e53d9`](https://github.com/ardatan/graphql-mesh/commit/a4e53d9407b8dcb4b57fb233b8dddfee770d06f5)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`qs@6.13.0` ↗︎](https://www.npmjs.com/package/qs/v/6.13.0) (from `6.12.3`, in
    `dependencies`)

- [#7443](https://github.com/ardatan/graphql-mesh/pull/7443)
  [`8bccd9a`](https://github.com/ardatan/graphql-mesh/commit/8bccd9a2475c49444a8751a1cdc25386fbacc2b7)
  Thanks [@ardatan](https://github.com/ardatan)! - POSSIBLE BREAKING CHANGE WARNING: This change is
  breaking for OpenAPI schemas that have discriminator mapping. It fixes a bug when you have keys in
  the discriminator mapping that are invalid per GraphQL spec. Now in the artifacts `@discriminator`
  directive's `mapping` argument is `[String!]!` instead of `ObjMap`. You should make sure both the
  consumer and the producer of the artifacts are updated to this version.

  ```yaml
  discriminator:
    propertyName: petType
    mapping:
      'pet-cat': '#/components/schemas/Cat'
      'pet-dog': '#/components/schemas/Dog'
  ```

  This OpenAPI used to be translated into;

  ```graphql
  @directive(mapping: { "pet-cat": "#/components/schemas/Cat", "pet-dog": "#/components/schemas/Dog" })
  ```

  But this is invalid in GraphQL spec, so now it's translated into;

  ```graphql
  @directive(mapping: [["pet-cat", "#/components/schemas/Cat"], ["pet-dog", "#/components/schemas/Dog"]])
  ```

## 0.4.6

### Patch Changes

- Updated dependencies
  [[`33c23e8`](https://github.com/ardatan/graphql-mesh/commit/33c23e83a60328df806a8adc8d262a0c6de7e5a4)]:
  - @graphql-mesh/utils@0.99.5
  - @graphql-mesh/types@0.99.5
  - @graphql-mesh/transport-common@0.4.5

## 0.4.5

### Patch Changes

- [#7388](https://github.com/ardatan/graphql-mesh/pull/7388)
  [`c4190a9`](https://github.com/ardatan/graphql-mesh/commit/c4190a9ca20a77356ba0ff165cb47da28c43ff2f)
  Thanks [@ardatan](https://github.com/ardatan)! - Fix the issue when a discriminator is used with a
  response that has multiple status codes

## 0.4.4

### Patch Changes

- Updated dependencies
  [[`597e790`](https://github.com/ardatan/graphql-mesh/commit/597e7905e542be06e7f576d8ffde3f94d7b0630b),
  [`597e790`](https://github.com/ardatan/graphql-mesh/commit/597e7905e542be06e7f576d8ffde3f94d7b0630b)]:
  - @graphql-mesh/utils@0.99.4
  - @graphql-mesh/types@0.99.4
  - @graphql-mesh/transport-common@0.4.4

## 0.4.3

### Patch Changes

- Updated dependencies
  [[`5e5dec5`](https://github.com/ardatan/graphql-mesh/commit/5e5dec51b571df8d23a4379f61fd7fbd7a3df58e),
  [`5e5dec5`](https://github.com/ardatan/graphql-mesh/commit/5e5dec51b571df8d23a4379f61fd7fbd7a3df58e)]:
  - @graphql-mesh/utils@0.99.3
  - @graphql-mesh/types@0.99.3
  - @graphql-mesh/transport-common@0.4.3

## 0.4.2

### Patch Changes

- Updated dependencies
  [[`b01f3ea`](https://github.com/ardatan/graphql-mesh/commit/b01f3eabdc42d8905e8d586a4845e8394c094033),
  [`0bdc18d`](https://github.com/ardatan/graphql-mesh/commit/0bdc18df3d150a61abf987b8829934ed4ca02eed),
  [`4bc495c`](https://github.com/ardatan/graphql-mesh/commit/4bc495c03493f18c85e11f3f5fb54b3c35d16d8e),
  [`4bc495c`](https://github.com/ardatan/graphql-mesh/commit/4bc495c03493f18c85e11f3f5fb54b3c35d16d8e),
  [`4bc495c`](https://github.com/ardatan/graphql-mesh/commit/4bc495c03493f18c85e11f3f5fb54b3c35d16d8e),
  [`345a814`](https://github.com/ardatan/graphql-mesh/commit/345a81490f5201f6ee2f378b1b9d83c5881c9730)]:
  - @graphql-mesh/string-interpolation@0.5.5
  - @graphql-mesh/transport-common@0.4.2
  - @graphql-mesh/types@0.99.2
  - @graphql-mesh/utils@0.99.2

## 0.4.1

### Patch Changes

- Updated dependencies
  [[`7800514`](https://github.com/ardatan/graphql-mesh/commit/780051468203f3e82e7fee4ac40ce8b8a2cb10a3),
  [`7800514`](https://github.com/ardatan/graphql-mesh/commit/780051468203f3e82e7fee4ac40ce8b8a2cb10a3),
  [`7800514`](https://github.com/ardatan/graphql-mesh/commit/780051468203f3e82e7fee4ac40ce8b8a2cb10a3)]:
  - @graphql-mesh/transport-common@0.4.1
  - @graphql-mesh/types@0.99.1
  - @graphql-mesh/utils@0.99.1

## 0.4.0

### Patch Changes

- [#6772](https://github.com/ardatan/graphql-mesh/pull/6772)
  [`27e3cc9`](https://github.com/ardatan/graphql-mesh/commit/27e3cc97c1218863cf2948902bdca050bd71d18a)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency [`qs@6.12.3` ↗︎](https://www.npmjs.com/package/qs/v/6.12.3) (from `6.12.2`, in
    `dependencies`)

- [#7218](https://github.com/ardatan/graphql-mesh/pull/7218)
  [`ededa2c`](https://github.com/ardatan/graphql-mesh/commit/ededa2c9e0fd44b338f2d3c66adfa1b59b130fa2)
  Thanks [@EmrysMyrddin](https://github.com/EmrysMyrddin)! - dependencies updates:
  - Updated dependency [`qs@6.12.3` ↗︎](https://www.npmjs.com/package/qs/v/6.12.3) (from `6.12.2`, in
    `dependencies`)

- [#7240](https://github.com/ardatan/graphql-mesh/pull/7240)
  [`3aa1583`](https://github.com/ardatan/graphql-mesh/commit/3aa1583db989ef79a706873e9e5786d1cf61de89)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`qs@6.12.3` ↗︎](https://www.npmjs.com/package/qs/v/6.12.3) (from `6.12.2`, in
    `dependencies`)
- Updated dependencies
  [[`69e6eb5`](https://github.com/ardatan/graphql-mesh/commit/69e6eb55b8e66024ccb7c97c017589e1eeb6bb1e),
  [`ededa2c`](https://github.com/ardatan/graphql-mesh/commit/ededa2c9e0fd44b338f2d3c66adfa1b59b130fa2),
  [`a8e3f00`](https://github.com/ardatan/graphql-mesh/commit/a8e3f003264f2a4703a35a08667818fa8800dc00),
  [`a8e3f00`](https://github.com/ardatan/graphql-mesh/commit/a8e3f003264f2a4703a35a08667818fa8800dc00),
  [`69e6eb5`](https://github.com/ardatan/graphql-mesh/commit/69e6eb55b8e66024ccb7c97c017589e1eeb6bb1e),
  [`69e6eb5`](https://github.com/ardatan/graphql-mesh/commit/69e6eb55b8e66024ccb7c97c017589e1eeb6bb1e)]:
  - @graphql-mesh/transport-common@0.4.0
  - @graphql-mesh/utils@0.99.0
  - @graphql-mesh/types@0.99.0

## 0.3.2

### Patch Changes

- [#7191](https://github.com/ardatan/graphql-mesh/pull/7191)
  [`a387451`](https://github.com/ardatan/graphql-mesh/commit/a38745126d8f7f58247afad9d4c16213c6dc4a65)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`qs@6.12.2` ↗︎](https://www.npmjs.com/package/qs/v/6.12.2) (from `6.12.1`, in
    `dependencies`)

## 0.3.1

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
  [`8a04cf7`](https://github.com/ardatan/graphql-mesh/commit/8a04cf7abff41122d5268c57acfb26e97712730b)]:
  - @graphql-mesh/cross-helpers@0.4.4
  - @graphql-mesh/transport-common@0.3.1
  - @graphql-mesh/types@0.98.10
  - @graphql-mesh/utils@0.98.10

## 0.3.0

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
  [[`f985978`](https://github.com/ardatan/graphql-mesh/commit/f9859784ad854207e4d32bda11c904b5301610ee),
  [`7544594`](https://github.com/ardatan/graphql-mesh/commit/75445949f91f225ffed15491b8040b61ec4cf3ae),
  [`7544594`](https://github.com/ardatan/graphql-mesh/commit/75445949f91f225ffed15491b8040b61ec4cf3ae)]:
  - @graphql-mesh/utils@0.98.9
  - @graphql-mesh/transport-common@0.3.0
  - @graphql-mesh/types@0.98.9

## 0.2.9

### Patch Changes

- [#7140](https://github.com/ardatan/graphql-mesh/pull/7140)
  [`6a99c52`](https://github.com/ardatan/graphql-mesh/commit/6a99c52644a399f9992487faa549907e36c73b9a)
  Thanks [@renovate](https://github.com/apps/renovate)! - Support graphql-js@16.9.0

## 0.2.8

### Patch Changes

- [#7054](https://github.com/ardatan/graphql-mesh/pull/7054)
  [`88d6232`](https://github.com/ardatan/graphql-mesh/commit/88d623289e187435ddc88bbe3f4623a727101207)
  Thanks [@ardatan](https://github.com/ardatan)! - Do not consume the uploaded file inside the fetch
  call, and pass it to the upstream directly as a stream
- Updated dependencies
  [[`88d6232`](https://github.com/ardatan/graphql-mesh/commit/88d623289e187435ddc88bbe3f4623a727101207),
  [`b5bf97c`](https://github.com/ardatan/graphql-mesh/commit/b5bf97c6fd92dbfa9ed88e03003910a1247149a0),
  [`4c75671`](https://github.com/ardatan/graphql-mesh/commit/4c756717247eb0a8f3431e31e6c86fc97297bd32),
  [`88d6232`](https://github.com/ardatan/graphql-mesh/commit/88d623289e187435ddc88bbe3f4623a727101207),
  [`88d6232`](https://github.com/ardatan/graphql-mesh/commit/88d623289e187435ddc88bbe3f4623a727101207)]:
  - @graphql-mesh/utils@0.98.8
  - @graphql-mesh/types@0.98.8
  - @graphql-mesh/transport-common@0.2.8

## 0.2.7

### Patch Changes

- Updated dependencies []:
  - @graphql-mesh/types@0.98.7
  - @graphql-mesh/utils@0.98.7
  - @graphql-mesh/transport-common@0.2.7

## 0.2.6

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
  [`270679b`](https://github.com/ardatan/graphql-mesh/commit/270679bb81046727ffe417800cbaa9924fb1bf5c)]:
  - @graphql-mesh/cross-helpers@0.4.3
  - @graphql-mesh/transport-common@0.2.6
  - @graphql-mesh/types@0.98.6
  - @graphql-mesh/utils@0.98.6

## 0.2.5

### Patch Changes

- Updated dependencies
  [[`c4d2249`](https://github.com/ardatan/graphql-mesh/commit/c4d22497b4249f9a0969e1d01efbe0721774ce73)]:
  - @graphql-mesh/utils@0.98.5
  - @graphql-mesh/types@0.98.5
  - @graphql-mesh/transport-common@0.2.5

## 0.2.4

### Patch Changes

- Updated dependencies
  [[`fb59244`](https://github.com/ardatan/graphql-mesh/commit/fb592447c12950582881b24c0ca035a34d2ca48c)]:
  - @graphql-mesh/transport-common@0.2.4
  - @graphql-mesh/types@0.98.4
  - @graphql-mesh/utils@0.98.4

## 0.2.3

### Patch Changes

- Updated dependencies
  [[`c47b2aa`](https://github.com/ardatan/graphql-mesh/commit/c47b2aa8c225f04157c1391c638f866bb01edffa)]:
  - @graphql-mesh/transport-common@0.2.3
  - @graphql-mesh/types@0.98.3
  - @graphql-mesh/utils@0.98.3

## 0.2.2

### Patch Changes

- [`96dd11d`](https://github.com/ardatan/graphql-mesh/commit/96dd11d3c5b70a4971e56d47c8b200d4dc980f38)
  Thanks [@ardatan](https://github.com/ardatan)! - Bump GraphQL Tools versions

- Updated dependencies
  [[`96dd11d`](https://github.com/ardatan/graphql-mesh/commit/96dd11d3c5b70a4971e56d47c8b200d4dc980f38)]:
  - @graphql-mesh/transport-common@0.2.2
  - @graphql-mesh/cross-helpers@0.4.2
  - @graphql-mesh/types@0.98.2
  - @graphql-mesh/utils@0.98.2

## 0.2.1

### Patch Changes

- Updated dependencies
  [[`3d88cb8`](https://github.com/ardatan/graphql-mesh/commit/3d88cb8ff1829081411fcb2051ad18d7f89536ba),
  [`6044b7f`](https://github.com/ardatan/graphql-mesh/commit/6044b7f8bd72ee3d4460d9f09f303ea6fc4e007b)]:
  - @graphql-mesh/string-interpolation@0.5.4
  - @graphql-mesh/types@0.98.1
  - @graphql-mesh/utils@0.98.1
  - @graphql-mesh/transport-common@0.2.1

## 0.2.0

### Patch Changes

- [#6845](https://github.com/ardatan/graphql-mesh/pull/6845)
  [`d793807`](https://github.com/ardatan/graphql-mesh/commit/d793807f43ece9bf797f1b9fc9252ab959753492)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`qs@6.12.1` ↗︎](https://www.npmjs.com/package/qs/v/6.12.1) (from `6.12.0`, in
    `dependencies`)

- [#6779](https://github.com/ardatan/graphql-mesh/pull/6779)
  [`6399add`](https://github.com/ardatan/graphql-mesh/commit/6399addeeca2d5cf0bf545c537d01c784de65e84)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - Explicitly specify type for type exports

- Updated dependencies
  [[`2fcadce`](https://github.com/ardatan/graphql-mesh/commit/2fcadce67b9acbcab2a14aa9ea57dbb84101f0b5),
  [`2fcadce`](https://github.com/ardatan/graphql-mesh/commit/2fcadce67b9acbcab2a14aa9ea57dbb84101f0b5),
  [`2fcadce`](https://github.com/ardatan/graphql-mesh/commit/2fcadce67b9acbcab2a14aa9ea57dbb84101f0b5),
  [`6399add`](https://github.com/ardatan/graphql-mesh/commit/6399addeeca2d5cf0bf545c537d01c784de65e84),
  [`6399add`](https://github.com/ardatan/graphql-mesh/commit/6399addeeca2d5cf0bf545c537d01c784de65e84)]:
  - @graphql-mesh/transport-common@0.2.0
  - @graphql-mesh/types@0.98.0
  - @graphql-mesh/utils@0.98.0

## 0.1.6

### Patch Changes

- Updated dependencies
  [[`52f74e7`](https://github.com/ardatan/graphql-mesh/commit/52f74e75219a32d30dea693a571c64c9c7519eb6)]:
  - @graphql-mesh/types@0.97.5
  - @graphql-mesh/utils@0.97.5
  - @graphql-mesh/transport-common@0.1.5

## 0.1.5

### Patch Changes

- Updated dependencies
  [[`e2fb7ed`](https://github.com/ardatan/graphql-mesh/commit/e2fb7edb8b02a53fa6f1b1f1fba629ea7c84488f),
  [`e2fb7ed`](https://github.com/ardatan/graphql-mesh/commit/e2fb7edb8b02a53fa6f1b1f1fba629ea7c84488f),
  [`ff33394`](https://github.com/ardatan/graphql-mesh/commit/ff3339451d8911f9b9265e158ad86844648ee12f)]:
  - @graphql-mesh/utils@0.97.4
  - @graphql-mesh/types@0.97.4
  - @graphql-mesh/transport-common@0.1.4

## 0.1.4

### Patch Changes

- Updated dependencies
  [[`57f4a60`](https://github.com/ardatan/graphql-mesh/commit/57f4a601c1f9819937c784ab9aae68f3368cbefd)]:
  - @graphql-mesh/types@0.97.3
  - @graphql-mesh/utils@0.97.3
  - @graphql-mesh/transport-common@0.1.3

## 0.1.3

### Patch Changes

- Updated dependencies
  [[`7a712ab`](https://github.com/ardatan/graphql-mesh/commit/7a712ab915ac3216765951080e689d510b5682a6)]:
  - @graphql-mesh/types@0.97.2
  - @graphql-mesh/utils@0.97.2
  - @graphql-mesh/transport-common@0.1.2

## 0.1.2

### Patch Changes

- [#6645](https://github.com/ardatan/graphql-mesh/pull/6645)
  [`9667954`](https://github.com/ardatan/graphql-mesh/commit/96679547598ccdaf765335b13b937248df662d77)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency [`qs@6.12.0` ↗︎](https://www.npmjs.com/package/qs/v/6.12.0) (from `6.11.2`, in
    `dependencies`)

## 0.1.1

### Patch Changes

- Updated dependencies
  [[`dbaf72c`](https://github.com/ardatan/graphql-mesh/commit/dbaf72c4520f64524dce14b798019639c4d57020)]:
  - @graphql-mesh/types@0.97.1
  - @graphql-mesh/utils@0.97.1
  - @graphql-mesh/transport-common@0.1.1

## 0.1.0

### Patch Changes

- Updated dependencies
  [[`92dce67`](https://github.com/ardatan/graphql-mesh/commit/92dce67df35d70001ca9c818870a85256175279a),
  [`70b05a2`](https://github.com/ardatan/graphql-mesh/commit/70b05a20a948b5ebed5306c14710c8839225cdad)]:
  - @graphql-mesh/types@0.97.0
  - @graphql-mesh/utils@0.97.0
  - @graphql-mesh/transport-common@0.1.0

## 0.0.3

### Patch Changes

- Updated dependencies
  [[`0f274ef`](https://github.com/ardatan/graphql-mesh/commit/0f274ef8177068da65e50e08607998d0ed63e8b9)]:
  - @graphql-mesh/utils@0.96.6
  - @graphql-mesh/types@0.96.6
  - @graphql-mesh/transport-common@0.0.3

## 0.0.2

### Patch Changes

- [#6563](https://github.com/ardatan/graphql-mesh/pull/6563)
  [`2138dea`](https://github.com/ardatan/graphql-mesh/commit/2138dea53c28fafe92fa1dc4243e3329d401d064)
  Thanks [@ardatan](https://github.com/ardatan)! - Handle nullable required fields as nullable in
  GraphQL

- Updated dependencies
  [[`4b3ea1d`](https://github.com/ardatan/graphql-mesh/commit/4b3ea1d4ac804341d8dcae289ec1eac37026b908)]:
  - @graphql-mesh/types@0.96.5
  - @graphql-mesh/transport-common@0.0.2
  - @graphql-mesh/utils@0.96.5

## 0.0.1

### Patch Changes

- [#6541](https://github.com/ardatan/graphql-mesh/pull/6541)
  [`a7984e5`](https://github.com/ardatan/graphql-mesh/commit/a7984e5ab214ddd7f75dca0f03b2e7e8ad768211)
  Thanks [@ardatan](https://github.com/ardatan)! - New Fusion packages

- Updated dependencies
  [[`ae7b085`](https://github.com/ardatan/graphql-mesh/commit/ae7b085e93ba911f03bbfd2a15ff9ca8be9f4de8),
  [`a7984e5`](https://github.com/ardatan/graphql-mesh/commit/a7984e5ab214ddd7f75dca0f03b2e7e8ad768211)]:
  - @graphql-mesh/types@0.96.4
  - @graphql-mesh/transport-common@0.0.1
  - @graphql-mesh/utils@0.96.4
