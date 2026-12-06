# @omnigraph/grpc

## 0.4.0

### Minor Changes

- [#9847](https://github.com/ardatan/graphql-mesh/pull/9847)
  [`f9b41bc`](https://github.com/ardatan/graphql-mesh/commit/f9b41bc23325f130e39244b1748ba4e7eecd2b4f)
  Thanks [@ardatan](https://github.com/ardatan)! - Loader-generated subgraphs are federation-ready
  at load time, and hand-written SDL gets a first-class Compose entry point.

  ### Why

  Mesh Compose previously had to invent Mesh-spec `@link` imports and `@composeDirective` for every
  loader subgraph. That made loader/hand SDL incomplete for schema registries until after a Compose
  pass, and forced hand-written flows to copy-paste `buildASTSchema(parse(readFileSync(...)))`.

  ### What changed
  - **`importMeshDirectives`** lives in **`@graphql-mesh/utils`** so protocol loaders do not depend
    on `@graphql-mesh/fusion-composition`. Mesh composition re-exports it for Compose.
  - Loaders stamp Mesh `@link` + `@composeDirective` via `importMeshDirectives([...])` (explicit
    list). **Connectors loaders keep full `directive @connect` / `@source` defs** so printed
    subgraph SDL is GraphQL.js-valid, but **do not stamp `@composeDirective(name: "@connect")`**.
    Mesh Compose stamps composeDirective (+ any missing connect defs) **only on Guild input**
    (`prepareConnectorsBeforeGuild`), then `finalizeConnectorsSupergraph` emits `@join__directive`
    and drops composeDirective / native connect defs from the final supergraph.
  - Mesh-spec `@link` URLs start at **`https://specs.graphql-mesh.dev/<name>/v0.1`**. Shared Mesh
    **core** directives (`@transport`, `@merge`, `@hoist`, `@source`/`@meshSource`, `@resolveTo`,
    `@pubsubOperation`, `@pubsubPublish`, `@extraSchemaDefinitionDirective`, …) use **`core/v0.1`**.
    Protocol loaders use a separate protocol URL (e.g. `sql/v0.1` for `@sql` only) plus `core/v0.1`
    for `@transport`. Older Mesh `@link` prefixes remain accepted when reading existing supergraphs;
    Compose only stamps `specs.graphql-mesh.dev`.
  - **Spec contract:** `parseMeshSpecUrl` / `assertSupportedMeshSpec` (/`OnSchema`) - transports
    validate supported protocol/`core` versions when a matching `@link` is present; Compose asserts
    after stamping. Hive Gateway can reuse the same helpers later.
  - Hand-written SDL: prefer **`subgraphs: [{ name?, schema }]`** where `schema` is
    `MaybePromise<GraphQLSchema | DocumentNode | string>` (inline SDL, path, or URL). **`name` is
    optional** when the schema has `@transport(subgraph: ...)` (conflict if both differ; error if
    neither). Or use **`loadSubgraphFromSDL(name?, schema, options?)`**. Mesh `@link` /
    `@composeDirective` belong in that SDL (or come from a loader).
  - **GM-41:** after Guild composition, **`finalizeMeshJoinDirectives`** rewrites schema
    `@transport` to **`@join__directive(graphs:, name: "transport", args:)`** for protocol kinds
    (sql/thrift/protobuf/neo4j/…), dropping `subgraph` when it matches `@join__graph`. Pure `http`
    with matching location is dropped. **Connect:** bare connect omits transport (Gateway infers
    `kind: "connect"` from join connect/source). Remaining connect options/headers stay a **native**
    `@transport(kind: "connect", subgraph, location?, options/headers)` - Apollo Router Connectors
    reject Mesh `@transport` reconstituted from `@join__directive`. Join-carried protocol transport
    keeps `directive @transport` (+ `TransportOptions`) for Apollo reconstitution of non-connect
    kinds. Unused orphan transport artifacts are pruned when nothing remains.
  - **SDL print (loaders/compose):** subgraph `@connect` / selection use GraphQL `"""` only when the
    value has newlines; omit empty thrift `args`; omit default `Accept` /
    `Content-Type: application/json` from connect header mappings (runtime still defaults Accept
    when unset). Supergraph join args stay dense (escaped `\n`, no prefer-`"""`).
  - **GM-37 directive validation:** **`validateMeshDirectives`** (in `@graphql-mesh/utils`) runs at
    Compose ingest, at subgraph annotation, and in soft mode on transports. It rejects malformed
    Mesh `@link` URLs and directives imported from a spec family that does not own them (for example
    `@sql` imported from `core/v0.1`). In strict mode it requires the matching protocol `@link`
    (`sql`, `mongo`, `thrift`, `protobuf`, and `neo4j` for `kind: "neo4j"` subgraphs) whenever those
    directives are used. It reports directives placed on unsupported GraphQL locations, checks
    required and typed directive arguments (for example `@sql(table:, kind:)`,
    `@thrift__rpc(function:, selection:)`, `@protobuf__rpc(method:, selection:)`,
    `@mongo__*(collection:)`, and `@pubsubOperation(pubsubTopic:)`), and checks SQL, Mongo, Thrift,
    and Protobuf binder string syntax. Aliased Mesh imports (for example
    `import: [{ name: "@sql", as: "@db" }]`) are validated as the original directive, `@merge` is
    field-only, and Mesh `@source` is validated whenever the core `@link` imports it. Every error
    names the directive and the GraphQL coordinate. Protocol directives (`@sql`, `@thrift__rpc`,
    `@protobuf__rpc`, `@mongo__*`, and Neo4j model directives on Neo4j subgraphs) are no longer
    auto-imported into `core/v0.1`. Use `requireProtocolLinkForUsages: false` or `soft: true` to opt
    out of the protocol `@link` requirement.
  - **`convertSubgraphToFederationv2`:** skip type-level `@shareable` on `@key` entities; import
    only used Fed directives (+ `@shareable`).
  - Hive Gateway **`@graphql-mesh/fusion-runtime` yarn patch:** read
    `join__directive(name: "transport")`, infer `kind: "connect"` from join connect/source
    (including selection-only / virtual connectors with empty `join__graph(url:)` and no SCHEMA
    `@source`), accept `@source` from core URL, reject unsupported Mesh `@link` versions.

  Object-level `@shareable` / full Fed v2 conversion remains Compose-time
  (`convertSubgraphToFederationv2`) - loaders do not blanket-stamp `@shareable`.

  ### Migration

  Printed loader SDL includes Mesh `@link` / `@composeDirective` for Mesh directives, plus full
  Connectors `@connect` / `@source` defs - **not** `@composeDirective(name: "@connect")`. Supergraph
  SDL carries protocol transports as `@join__directive(name: "transport")` (native `@transport` may
  remain for connect options). Update snapshots. Hive Gateway must read join transport
  (fusion-runtime yarn patch until upstreamed).

  Hand-written SDL that uses Mesh protocol directives must import each one from its owning spec
  family and supply the required arguments. Compose now fails on a missing protocol `@link`, a
  missing required argument, or a malformed binder string:

  ```graphql
  # Before (no protocol @link, required kind is missing)
  type Query {
    albums: [Album!]! @sql(table: "albums")
  }

  # After
  extend schema
    @link(url: "https://specs.graphql-mesh.dev/sql/v0.1", import: ["@sql"])
    @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@transport"])

  type Query {
    albums: [Album!]! @sql(table: "albums", kind: ROWS)
  }
  ```

  Hand-written Compose configs can replace custom file loaders:

  ```ts
  // Before
  sourceHandler: () => ({
    name: 'movies',
    schema$: buildASTSchema(parse(readFileSync('./movies.graphql', 'utf8')), {
      assumeValidSDL: true,
      assumeValid: true
    })
  })

  // After
  subgraphs: [
    {
      name: 'movies',
      schema: './movies.graphql' // or inline SDL / DocumentNode / GraphQLSchema / Promise
    }
  ]
  ```

  For registry publish, prefer `mesh-compose --subgraph <name>` (still adds `@shareable` / full Fed
  v2 object conversion) then Hive / GraphOS publish. Loader and hand-written SDL already carry Mesh
  `@link` / `@composeDirective` so Compose does not invent them.

  OpenAPI / RAML emit goes through `@omnigraph/json-schema`, so those subgraphs pick up the same
  federation-ready behavior without separate package bumps in this changeset.

  ### Follow-up (not in this PR)

  **GM-41 remainder:** Mesh field/type dirs (`@hoist`, `@merge`, `@source`, …) → `@join__directive`.
  Upstream Hive Gateway `fusion-runtime` should absorb the yarn patch (join transport read, connect
  infer, `@source` from core URL, Mesh `@link` version assert).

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

- [#9745](https://github.com/ardatan/graphql-mesh/pull/9745)
  [`080bc57`](https://github.com/ardatan/graphql-mesh/commit/080bc575d7f964fb219a797f903e77783f90966d)
  Thanks [@ardatan](https://github.com/ardatan)! - See `.changeset/node22-yoga6-shared.md` for the
  shared platform breaking change (Node `>=22.18.0`, GraphQL `^16 || ^17`, Hive logger/pubsub,
  destroy-pubsub replaced by disposables, promise helpers).

  ## Motivation

  Invalid `includeDirs` used `return Promise.reject` . Throwing matches other Omnigraph loaders.

  ## What changed ()
  - Invalid `includeDirs` throws instead of `return Promise.reject`

  ## How to migrate

  Prefer try/catch around `loadGraphQLSchemaFromGrpc`.

  #### Example

  ```ts
  import { loadGraphQLSchemaFromGrpc } from '@omnigraph/protobuf'

  const schema = await loadGraphQLSchemaFromGrpc('Grpc', {
    source: './service.proto',
    endpoint: 'localhost:50051'
  })
  ```

- [#9881](https://github.com/ardatan/graphql-mesh/pull/9881)
  [`d18f4c3`](https://github.com/ardatan/graphql-mesh/commit/d18f4c3a7ecb1c8f588d25919b8ecb4a8ce357f6)
  Thanks [@ardatan](https://github.com/ardatan)! - Breaking (0.x): `@protobuf__rpc` now requires
  `method: String!` and `selection: String!` (aligned with the published protobuf family SDL and
  runtime binding).

  ### Why

  The specs host and loader stamped `method` / `selection` as optional, but every executable binding
  needs a non-empty method name and a selection mapping. Hand-authored SDL that omitted them only
  failed later at transport setup.

  ### What changed
  - Loader `protobufRpcDirective` and `specs/content/protobuf/v0.1` mark `method` and `selection` as
    non-null.
  - Transport rejects apps missing `method` (or with an empty method) and missing `selection`.
  - `args` stays optional so empty request messages can omit it (same empty-omit pattern as Thrift).
  - Join finalize (`prepareJoinDirectiveArgs`) still omits empty `args: ""`, but keeps empty
    `selection: ""` so an empty-response RPC is not mistaken for a missing selection after
    reconstitution.

  ### Migration

  On every `@protobuf__rpc` application, always set `method` and `selection`. Example:

  ```graphql
  type Query {
    moviesByYear(year: Int!): MoviesResult!
      @protobuf__rpc(
        service: "Example"
        method: "GetMovies"
        args: """
        1(message): $args {
          2(int64): $args.year
        }
        """
        selection: """
        result: 1(repeated message) {
          name: 1(string)
          year: 2(int64)
        }
        """
      )
  }
  ```

  Omit `args` only when the RPC request message is empty. Loader-generated schemas already emit both
  required args.

- [#9837](https://github.com/ardatan/graphql-mesh/pull/9837)
  [`bb7fdc4`](https://github.com/ardatan/graphql-mesh/commit/bb7fdc4d4a9dbd188dbb4e0b0a3d42e8b575288b)
  Thanks [@ardatan](https://github.com/ardatan)! - Breaking cutover: gRPC author/loader/transport
  surface replaced by a generic protobuf RPC stack that matches Mesh's other typed-RPC author
  surfaces.

  ### Why

  Hand-written and AI-authored SDL should describe protobuf RPCs without opaque `roots` /
  FileDescriptorSet bags on `@transport`. One transport kind covers gRPC dial today and HTTP unary
  via `http(s)://` locations. Field wire layout lives in typed `args` / `selection` mapping strings
  (field id + protobuf type), not in embedded descriptors.

  ### Packages / entrypoints

  | Before                                 | After                                          |
  | -------------------------------------- | ---------------------------------------------- |
  | `@omnigraph/grpc` / `loadGrpcSubgraph` | `@omnigraph/protobuf` / `loadProtobufSubgraph` |
  | `@graphql-mesh/transport-grpc`         | `@graphql-mesh/transport-protobuf`             |
  | `@transport(kind: "grpc")`             | `@transport(kind: "protobuf")`                 |

  Legacy Mesh handler package `@graphql-mesh/grpc` still exists but depends on the new transport
  name.

  ### Author surface
  - Directive: `@protobuf__rpc(service, method!, args, selection!, stream, entity)`
  - `args` encodes GraphQL field arguments into the request message
    (`fieldId(protoType): $args.<path>` at the root, relative inside nested messages; relative
    `input.<field>` is also accepted)
  - `selection` decodes the response message into GraphQL fields
    (`graphqlField: fieldId(protoType)`, aligned with Thrift, SQL, Mongo, and Connect; wire-id-first
    `fieldId(protoType): graphqlField` is also accepted)
  - Loader emits indented multiline strings with `#` comments
  - Recursive messages use cycle-aware `message&` / `message&N`; mutual request recursion emits
    relative binds so nested scopes do not reuse root `$args.input.*` field lists
  - Package folders are `packages/loaders/protobuf` and `packages/transports/protobuf`
  - No `@grpcMethod`, `@grpcConnectivityState`, `@enum` stamps, or synthetic connectivity fields
  - No `options.roots` on `@transport`

  ### Transforms (Mesh composition, `packages/fusion/composition`)

  Rename / naming-convention rewrite `@protobuf__rpc(args|selection)` binds (both
  GraphQL-field-first and wire-id-first) to the public GraphQL names (no Mesh `@source` /
  `@meshSource`). ById semantic conventions stamp `@key` + `entity: true` instead of Mesh `@merge`.

  - Field renames are **type-scoped** (e.g. `Review.year` does not rewrite `Movie.year`; a root
    field rename does not rewrite the same name on an unrelated input/object type)
  - `#` comments are ignored while rewriting binds, including in the same gaps the mapping parser's
    `skipWs` accepts (after `:` and before the wire id in GraphQL-field-first form, and matching
    wire-id-first separators). That skip rule lives in `@graphql-mesh/utils`
    (`skipProtobufMappingWs` / `PROTOBUF_MAPPING_SKIP_WS`) so the parser and composition bind
    matchers stay aligned
  - Compose-time `validateMeshDirectives` protobuf binder syntax accepts the same
    GraphQL-field-first and wire-id-first shapes as the transport `parseMapping` (including `#`
    trivia via the shared skip helper)
  - Bind-rewrite helpers skip `#` comments when matching parentheses and resolving `message@Name`
    (`protobuf-mapping-syntax.ts`), and `PROTOBUF_MAPPING_SKIP_WS` requires each `#` comment token
    to end at newline or EOS so long `#` runs cannot ReDoS composition
  - When a parent field rename and an argument rename diverge, the transform emits dual
    `$this.<parentPath>|$args.<argsPath>`. Runtime prefers a present parent key, then the explicit
    args path. Single-form `$this.path` still means parent-or-args with the same path
  - `createNamingConventionTransform({ fieldArgumentNames })` feeds arg renames into that protobuf
    pass even when no fields are renamed

  ### Loader config

  ```ts
  import { loadProtobufSubgraph } from '@omnigraph/protobuf'

  loadProtobufSubgraph('movies', {
    type: 'grpc', // reserved for future HTTP-oriented emit conventions
    endpoint: 'localhost:50051',
    source: { file: './service.proto' }
  })
  ```

  Same `.proto` / reflection parse for all `type` values. Day one emit targets gRPC dial
  (`host:port`). HTTP unary can be hand-authored now via HTTPS `location`; loader emit for
  additional dial shapes can land later without a new package.

  ### Dial
  - Non-HTTP `location` (e.g. `localhost:50051`) → gRPC channel + length-prefixed frames
  - `http(s)://…` → unary HTTP POST to `{location}/{Service}/{Method}`
  - Default HTTP `Content-Type` is `application/proto`; override via `@transport(headers:)` when a
    server expects `application/protobuf`
  - HTTP path uses Mesh fetch: `context.fetch` / transport `fetch` / `@whatwg-node/fetch` (same as
    REST), not bare global `fetch`

  E2E: `e2e/protobuf-http` runs hand `@protobuf__rpc` SDL against HTTP protobuf upstreams (flat hand
  args use `$args.*`; loader Input RPCs emit `$args.input.<field>` and still accept relative
  `input.<field>`).

  ### Migration
  1. Replace dependency `@omnigraph/grpc` -> `@omnigraph/protobuf` and
     `@graphql-mesh/transport-grpc` -> `@graphql-mesh/transport-protobuf`.
  2. Replace `loadGrpcSubgraph` with `loadProtobufSubgraph` and set `type: 'grpc'`.
  3. Recompose: expect `kind: "protobuf"` and `@protobuf__rpc` instead of `kind: "grpc"` /
     `@grpcMethod` / `@enum` / connectivity fields / `options.roots`.
  4. Hand-written subgraphs: rewrite field directives to `@protobuf__rpc` with explicit `args`
     (`fieldId(protoType): $args.<path>`) and GraphQL-field-first `selection`
     (`graphqlField: fieldId(protoType)`); drop connectivity Query fields. Wire-id-first `selection`
     and relative `input.<field>` `args` remain accepted for compatibility.
  5. Flat hand GraphQL args should bind with `$args.<name>` (or `$this...|$args...` after divergent
     renames). Loader-emitted Input RPCs emit `$args.input.<field>` paths; nested input field
     renames are type-scoped and do not follow argument rename maps.
  6. Gateway: register `transports.protobuf` (or rely on `@graphql-mesh/transport-protobuf`
     resolution by kind).
  7. Snapshot / e2e updates: composed SDL and any tests asserting old directive names, roots JSON,
     Mesh `@source` / `@merge` on protobuf RPC, or non-dual `$this` after divergent renames will
     break on purpose.

  Hand HTTP protobuf SDL examples: `packages/loaders/protobuf/examples/movies-connect.graphql`,
  `movies-twirp.graphql`.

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
  [`ef3897f`](https://github.com/ardatan/graphql-mesh/commit/ef3897fd8ec24a04a5006a637546207f00ca2128),
  [`ba37943`](https://github.com/ardatan/graphql-mesh/commit/ba379435f3d5cf5fcaacde4ff97eccedf31806bd),
  [`61da679`](https://github.com/ardatan/graphql-mesh/commit/61da679fc946374cbb6e18c9de1f4b158df9cc88),
  [`f9b41bc`](https://github.com/ardatan/graphql-mesh/commit/f9b41bc23325f130e39244b1748ba4e7eecd2b4f),
  [`f9b41bc`](https://github.com/ardatan/graphql-mesh/commit/f9b41bc23325f130e39244b1748ba4e7eecd2b4f),
  [`c1aa88e`](https://github.com/ardatan/graphql-mesh/commit/c1aa88eda5339764dbcc7a347ae6e459a61ff2ca),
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
