# @graphql-mesh/transport-sql

## 0.3.3

### Patch Changes

#### dependencies updates:

[#10373](https://github.com/ardatan/graphql-mesh/pull/10373) · [`10026a0`](https://github.com/ardatan/graphql-mesh/commit/10026a004d89a58556a963fe374ecc8a327868dd) · Thanks [@dependabot](https://github.com/apps/dependabot)

- Updated dependency [`@apollo/subgraph@^2.17.2` ↗︎](https://www.npmjs.com/package/@apollo/subgraph/v/2.17.2) (from `^2.17.1`, in `dependencies`)

#### Updated dependencies

[`f1ab847`](https://github.com/ardatan/graphql-mesh/commit/f1ab847fba9ee9adccc65e10b3ebc46051400ef3)

- `@graphql-mesh/utils@0.108.8`

## 0.3.2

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
[`4eb1af6`](https://github.com/ardatan/graphql-mesh/commit/4eb1af64512dcdb8cd52376d73a9809ea4c1a20d)

- `@graphql-mesh/transport-common@2.0.7`
- `@graphql-mesh/utils@0.108.7`
- `@graphql-mesh/string-interpolation@0.6.5`

## 0.3.1

### Patch Changes

#### dependencies updates:

[#10267](https://github.com/ardatan/graphql-mesh/pull/10267) ·
[`b4d2735`](https://github.com/ardatan/graphql-mesh/commit/b4d27356372daffff1a64d5f412c0c53dea05bec)
· Thanks [@ardatan](https://github.com/ardatan)

- Updated dependency [`mysql2@^3.27.0` ↗︎](https://www.npmjs.com/package/mysql2/v/3.27.0) (from
  `^3.26.6`, in `dependencies`)

#### dependencies updates:

[#10267](https://github.com/ardatan/graphql-mesh/pull/10267) ·
[`b4d2735`](https://github.com/ardatan/graphql-mesh/commit/b4d27356372daffff1a64d5f412c0c53dea05bec)
· Thanks [@ardatan](https://github.com/ardatan)

- Updated dependency [`mysql2@^3.27.0` ↗︎](https://www.npmjs.com/package/mysql2/v/3.27.0) (from
  `^3.26.6`, in `dependencies`)

#### Updated dependencies

[`b4d2735`](https://github.com/ardatan/graphql-mesh/commit/b4d27356372daffff1a64d5f412c0c53dea05bec)
·
[`b4d2735`](https://github.com/ardatan/graphql-mesh/commit/b4d27356372daffff1a64d5f412c0c53dea05bec)
·
[`b4d2735`](https://github.com/ardatan/graphql-mesh/commit/b4d27356372daffff1a64d5f412c0c53dea05bec)
·
[`b4d2735`](https://github.com/ardatan/graphql-mesh/commit/b4d27356372daffff1a64d5f412c0c53dea05bec)

- `@graphql-mesh/transport-common@2.0.6`
- `@graphql-mesh/utils@0.108.6`

## 0.3.0

### Minor Changes

- [#10184](https://github.com/ardatan/graphql-mesh/pull/10184)
  [`49a1281`](https://github.com/ardatan/graphql-mesh/commit/49a1281248b8f2f96c0234690e96397c2811e296)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency [`@dataplan/pg@^1.3.0`](https://www.npmjs.com/package/@dataplan/pg/v/1.3.0)
    (from `^1.2.2`, in `dependencies`)
  - Updated dependency [`grafast@^1.3.0`](https://www.npmjs.com/package/grafast/v/1.3.0) (from
    `^1.2.0`, in `dependencies`)

### Patch Changes

- [#10173](https://github.com/ardatan/graphql-mesh/pull/10173)
  [`cf3e866`](https://github.com/ardatan/graphql-mesh/commit/cf3e866af96eda52e95fbfb4a354d0b6a73a925f)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`mysql2@^3.26.6` ↗︎](https://www.npmjs.com/package/mysql2/v/3.26.6) (from
    `^3.26.4`, in `dependencies`)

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
  - Updated dependency [`@dataplan/pg@^1.3.0` ↗︎](https://www.npmjs.com/package/@dataplan/pg/v/1.3.0)
    (from `^1.2.2`, in `dependencies`)
  - Updated dependency [`grafast@^1.3.0` ↗︎](https://www.npmjs.com/package/grafast/v/1.3.0) (from
    `^1.2.0`, in `dependencies`)
- Updated dependencies
  [[`e6e0cfb`](https://github.com/ardatan/graphql-mesh/commit/e6e0cfb6e94f79494829b719c7242307f1098bbb),
  [`b2f2a0e`](https://github.com/ardatan/graphql-mesh/commit/b2f2a0e28f2935e42c5681b5ffea0023cca83991)]:
  - @graphql-mesh/utils@0.108.4
  - @graphql-mesh/string-interpolation@0.6.4
  - @graphql-mesh/transport-common@2.0.5

## 0.2.4

### Patch Changes

- [#10153](https://github.com/ardatan/graphql-mesh/pull/10153)
  [`37be27d`](https://github.com/ardatan/graphql-mesh/commit/37be27df1c3feb9ae9d529b37e16102daf597feb)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`mysql2@^3.26.4` ↗︎](https://www.npmjs.com/package/mysql2/v/3.26.4) (from
    `^3.26.1`, in `dependencies`)

## 0.2.3

### Patch Changes

- [#10126](https://github.com/ardatan/graphql-mesh/pull/10126)
  [`97706e4`](https://github.com/ardatan/graphql-mesh/commit/97706e4952e98ddb0fb0489b9273ab3d21d35f97)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`tslib@^2.9.1` ↗︎](https://www.npmjs.com/package/tslib/v/2.9.1) (from
    `^2.4.0`, in `dependencies`)
- Updated dependencies
  [[`97706e4`](https://github.com/ardatan/graphql-mesh/commit/97706e4952e98ddb0fb0489b9273ab3d21d35f97),
  [`69e1973`](https://github.com/ardatan/graphql-mesh/commit/69e1973a713a97742d40bad1c5ec884f59fe8b8f),
  [`97706e4`](https://github.com/ardatan/graphql-mesh/commit/97706e4952e98ddb0fb0489b9273ab3d21d35f97)]:
  - @graphql-mesh/string-interpolation@0.6.3
  - @graphql-mesh/transport-common@2.0.4
  - @graphql-mesh/utils@0.108.3

## 0.2.2

### Patch Changes

- [#10105](https://github.com/ardatan/graphql-mesh/pull/10105)
  [`1d76058`](https://github.com/ardatan/graphql-mesh/commit/1d76058f1a33c12d6eda859ca902ef10c6ae4f01)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`graphile-config@^1.1.3` ↗︎](https://www.npmjs.com/package/graphile-config/v/1.1.3) (from
    `^1.1.2`, in `dependencies`)
- Updated dependencies
  [[`7ad5f24`](https://github.com/ardatan/graphql-mesh/commit/7ad5f24875f4affde1b8303e39706b53a074feff)]:
  - @graphql-mesh/utils@0.108.2
  - @graphql-mesh/transport-common@2.0.3
  - @graphql-mesh/string-interpolation@0.6.2

## 0.2.1

### Patch Changes

- [#10084](https://github.com/ardatan/graphql-mesh/pull/10084)
  [`544e73a`](https://github.com/ardatan/graphql-mesh/commit/544e73a1f0e1abb6ea641c050be86aaab524258e)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`mysql2@^3.26.1` ↗︎](https://www.npmjs.com/package/mysql2/v/3.26.1) (from
    `^3.26.0`, in `dependencies`)

## 0.2.0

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

- [#9840](https://github.com/ardatan/graphql-mesh/pull/9840)
  [`5c0e5e3`](https://github.com/ardatan/graphql-mesh/commit/5c0e5e3406618eab41a0515d7f1d12837cca2c45)
  Thanks [@ardatan](https://github.com/ardatan)! - SQL subgraph stack with @sql and transport kind
  sql

  ### Why

  SQL access needed one hand-writable field directive and one transport kind covering reads and
  writes, matching other Mesh protocol stacks.

  ### What changed

  Adds @omnigraph/sql and @graphql-mesh/transport-sql with @sql (kind ROW | ROWS | CONNECTION |
  COUNT | INSERT | UPDATE | DELETE) and transport kind: "sql". Relations use the same @sql with
  $this binders in where. MySQL handler aligns with the new stack.

  ### Migration

  ```graphql
  type Query {
    user(id: ID!): User @sql(kind: ROW, table: "users", where: { id: "$args.id" })
  }
  ```

  Point Compose at the SQL loader and regenerate composed SDL.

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
  - @graphql-mesh/transport-common@2.0.1

## 0.1.0

### Major Changes

- Initial release: execute `@sql` with transport `kind: "sql"` (sqlite / mysql / postgres).
  Type-level `@sql` wires Federation `resolveReference` + `Query._entities`; ROW/ROWS equality
  lookups are DataLoader-batched.
