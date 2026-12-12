# @graphql-mesh/json-selection

## 0.1.2

### Patch Changes

- [#10126](https://github.com/ardatan/graphql-mesh/pull/10126)
  [`97706e4`](https://github.com/ardatan/graphql-mesh/commit/97706e4952e98ddb0fb0489b9273ab3d21d35f97)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`tslib@^2.9.1` ↗︎](https://www.npmjs.com/package/tslib/v/2.9.1) (from
    `^2.4.0`, in `dependencies`)

## 0.1.1

### Patch Changes

- [#10112](https://github.com/ardatan/graphql-mesh/pull/10112)
  [`5d1b95f`](https://github.com/ardatan/graphql-mesh/commit/5d1b95f82298e6581eadb063320b31f716a5e3b1)
  Thanks [@ardatan](https://github.com/ardatan)! - `@graphql-tools/stitch` no longer depends on
  `@graphql-mesh/utils`. Shared `@resolveTo` helpers (`normalizeResolveToArgs`,
  `parseResolveToCoordinate`, `RESOLVE_TO_DIRECTIVE_SDL`) now live in
  `@graphql-mesh/json-selection`. `@graphql-mesh/utils` still re-exports them, so existing imports
  keep working.

## 0.1.0

### Minor Changes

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
  Thanks [@ardatan](https://github.com/ardatan)! - @resolveTo is planned as first-class stitch
  backbone hops

  ### Why

  Classic additionalResolvers and Island bridges for @resolveTo could not share the planned executor
  path, which blocked batch joins, JSONSelection args, and subscription pubsub topics from using the
  same hop model as Federation entity fetches.

  ### What changed
  - Flat and dotted {root...} / {args._} / {context._} / {env._} / {info._} templates, literals,
    nested object sourceArgs / additionalArgs, bracket and JSON-pointer parent paths,
    sourceSelectionSet, and resultType become Fetch hops with resolveToWrite (or stay on the planned
    path when already covered).
  - Batch joins (keysArg + keyField, optional valueKeyField) become BatchFetch hops with
    resolveToBatch.
  - sourceArgs / args and additionalArgs accept JSONSelection strings evaluated with applySelection
    ($this, $batch, and related roots). Classic object maps of pure placeholders compile to the same
    path at plan time. resultSelection maps remote payload fields onto the gateway selection.
    Classic keyField, keysArg, result, and filterBy remain.
  - Multi-field $batch sourceArgs keep parents distinct when they share a join key but differ in
    another mapped field. Unique join keys match by valueKeyField; duplicate join keys consume
    successive same-key rows in response order.
  - Previously unsupported shapes (bracketed destination argument paths, quoted-bracket args
    interpolation keys, number/boolean/null/array leaves) are planned as Fetch / BatchFetch hops, or
    rejected at compose time with clear diagnostics instead of INCOMPLETE_STITCH_PLAN.
  - Subscription @resolveTo(pubsubTopic:) and @pubsubOperation(pubsubTopic:) are a Subscription hop:
    the backbone subscribes via context.pubsub and applies optional filterBy / result, then hydrates
    missing entity fields per event.

  ### Migration

  ```graphql
  # Before: classic object-map sourceArgs
  @resolveTo(
    sourceName: "Users"
    sourceTypeName: "Query"
    sourceFieldName: "user"
    sourceArgs: { id: "{root.userId}" }
  )

  # After: JSONSelection sourceArgs (classic maps still work when every leaf is a pure placeholder)
  @resolveTo(
    sourceName: "Users"
    sourceTypeName: "Query"
    sourceFieldName: "user"
    sourceArgs: "{ id: $this.userId }"
  )
  ```

  Provide Mesh PubSub on the request context (context.pubsub) for pubsubTopic subscriptions.
  @graphql-mesh/fusion-runtime no longer synthesizes classic additionalResolvers for these shapes.
