# @graphql-mesh/json-selection

## 0.1.4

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

## 0.1.3

### Patch Changes

- [`b2f2a0e`](https://github.com/ardatan/graphql-mesh/commit/b2f2a0e28f2935e42c5681b5ffea0023cca83991)
  Thanks [@ardatan](https://github.com/ardatan)! - ## Connect self-ref cycles
  (`@omnigraph/json-schema` minor; OpenAPI/RAML and Mesh composition patch)

  ### What was wrong

  Direct JSON Schema / OpenAPI self-refs such as `User.friends: [User]` hit the Connect selection
  cycle / `visited` limit. The nest was omitted from `@connect(selection:)`, so gateway validation
  failed on unresolved connector fields.

  ### What was fixed
  - Auto-Connect roots rewrite those fields to scalar-leaf wrapper types (for example
    `User_friends`) and map `friends { id name }` in the parent selection so the nest stays
    printable.
  - Schema filters that mark source fields `@inaccessible` also hide matching leaves on generated
    wrappers and strip them from nested `@connect(selection:)` maps.
  - Wrapper provenance stays in-memory only on the live schema (`meshConnectCycleOf` and related
    extensions). Type renames remap that metadata. No public GraphQL directive is emitted for
    wrappers.

  ### Migration

  Generated SDL changes the field type from the cycling object to a wrapper with scalar leaves.
  Operations that assumed `friends: [User]` (or relied on a missing nest) must follow the wrapper
  shape:

  ```graphql
  # Before (often omitted from @connect selection under the cycle limit)
  type User {
    id: ID!
    name: String
    friends: [User]
  }

  # After
  type User {
    id: ID!
    name: String
    friends: [User_friends]
  }
  type User_friends {
    id: ID!
    name: String
  }
  ```

  Introspection shows `User_friends` (or `User_friendsN` when that name is already taken). OpenAPI
  and RAML loaders pick this up through the shared JSON Schema path. Mesh composition transforms
  keep filter / rename behavior aligned with the wrappers.

  ## Connectors enum and null parity (`@omnigraph/json-schema`, `@graphql-mesh/json-selection`)

  ### What was wrong

  After the transport-connect cutover, remapped enums and some null parents were wrong on the wire
  and in GraphQL results:

  - Request bodies sent GraphQL enum names such as `"_30"` instead of JSON Schema values such as
    `30`.
  - Plain `oneOf` unions used bare `$`, so response enums did not remap after `@enum` strip.
  - Missing or null enum fields could resolve to the string field name.
  - Missing nested objects became `{ leaf: null }` instead of GraphQL `null`.

  ### What was fixed
  - Request bodies bake GraphQL-to-JSON enum remaps with `->match` (same idea as path / query).
  - Plain `oneOf` unions expand member field selections (including enum `->match`).
  - Response enum fallback arms use `[@, @]` so missing or null enums resolve to null.
  - Nested object subselection on a missing or null parent stays `null`.

  ### Migration
  - Upstream bodies with remapped enums again receive JSON Schema values (for example `30`). If
    clients or mocks adapted to the broken `"_30"` form on 0.113.x, switch them back.
  - Clients that treated a missing nested object as a truthy `{ leaf: null }` object must use null
    checks again (`if (address)` is false when the parent is absent).
  - `format: date` inputs stay calendar date strings (`YYYY-MM-DD`). The old transport-rest rewrite
    to midnight UTC (`T00:00:00.000Z`) is not restored; use `format: date-time` when the upstream
    expects a DateTime.

  ## PubSub `$this` parent binding (`json-selection`, `subgraph`, `utils`, Mesh runtime, stitch)

  ### What was wrong

  `@pubsubPublish` / `@pubsubOperation` JSONSelection `$this` pointed at the bus payload or field
  result. That disagreed with `@connect` and the pubsub spec, where `$this` is the GraphQL parent.

  ### What was fixed

  `$this` binds to the GraphQL parent. The selection root (`$` / bare paths) remains the payload or
  field result. `$args` is unchanged.

  ### Migration

  If a `selection` relied on the previous incorrect `$this.foo` meaning a payload key, use `$.foo`
  for a standalone value projection (same idea as legacy `result: "foo"`). Bare `foo` is an
  object-map field (Connect top-level form, for example `id title: name`), not a value projection.
  Keep `$this` paths only for the GraphQL parent.

  ```graphql
  # Before (incorrect: $this meant payload)
  @pubsubPublish(topic: "user", selection: "id: $this.id")

  # After (payload key via $; $this is GraphQL parent when needed)
  @pubsubPublish(topic: "user", selection: "id: $.id")
  @pubsubPublish(topic: "user-{$this.tenant}", selection: "id: $.id")
  ```

  ## Rate-limit `$this` on nested fields (`@graphql-mesh/plugin-rate-limit`)

  ### What was wrong

  Nested `@rateLimit` identifier and message templates that used `$this` (or `this` / `root`) read
  the operation root value, so buckets and messages did not key off the parent object.

  ### What was fixed

  Nested fields bind `$this` to the parent object when the field resolves. Root fields still use the
  operation root value and keep the pre-execution check.

  ```graphql
  type User {
    id: ID!
    secret: String
      @rateLimit(max: 1, window: "1m", identifier: "{$this.id}", message: "Limited {$this.id}")
  }
  ```

  For `{ users { secret } }` with parents `{ id: "a" }` and `{ id: "b" }`, each user gets its own
  bucket (`a` / `b`), not a single bucket from `rootValue`.

  ## Raw response byte invalidation (`@graphql-tools/executor-common`)

  ### What was wrong

  `getRawResponseBytes` kept the original JSON bytes after a plugin assigned `errors` or
  `extensions`. Consumers that forward the complete envelope could resend a body that omitted those
  plugin changes.

  ### What was fixed

  Setting any result field (not only `data`) clears the cached bytes so forwarders fall back to the
  updated result.

  ```ts
  const { result } = createRawExecutionResult(bytes)
  result.errors = [new GraphQLError('blocked')]
  // Before: getRawResponseBytes(result) still returned the original bytes
  // After: getRawResponseBytes(result) is undefined; serialize from result instead
  ```

  ## Skip upload scan when there are no files (executor-http, delegate, stitch, batch-execute, batch-delegate)

  ### What was wrong

  HTTP execution always walked variables for uploads, even on entity / merge hops whose variables
  came from subgraph JSON with no files.

  ### What was fixed
  - Set `noFiles: true` on an `ExecutionRequest` whose variables the caller built without uploads.
    `@graphql-tools/executor-http` then sends JSON without an upload walk. The flag is a normal
    request property, so object spreads used by request transforms keep it.
  - Mesh stitch sets `noFiles` on backbone entity / batch merge hops when the hop binds no client
    variables. Classic merge resolvers leave the upload scan on by default; callers may pass
    `noFiles: true` on `delegateToSchema` / `batchDelegateToSchema` when they know the finalized
    request is upload-free.
  - When Hive Gateway batches same-tick subgraph hops, `mergeRequests` keeps `noFiles` only if every
    request in the batch opted in. Classic `batchDelegateToSchema` shared DataLoaders AND `noFiles`
    the same way across keys in one batch, so a marked call cannot suppress the upload scan for an
    unmarked peer.

  ```ts
  // Before: every hop scanned variables for Upload / Blob
  delegateToSchema({ schema, operation, fieldName, args, context, info })

  // After: opt out when the finalized variables are upload-free
  delegateToSchema({
    schema,
    operation,
    fieldName,
    args,
    context,
    info,
    noFiles: true
  })

  batchDelegateToSchema({
    schema,
    operation,
    fieldName,
    key,
    argsFromKeys,
    context,
    info,
    noFiles: true
  })
  ```

  `ExecutionRequest.noFiles` is also honored when calling an HTTP executor directly.

  ## Stitch plan-time facts and coerce follow-ups (stitch, delegate, federation, wrap)

  ### What was wrong

  Per-request AST walks rebuilt hop documents, projection, and variable bags on the hot path.
  Deferred plan / coerce gaps remained after the QueryPlan work: hydrate fragment bodies were
  recompiled per spread, delegated binds could pick unrelated same-named wire variables, union
  reentry could drop member merge keys, invalid subscription / mutation variables reached subscribe
  or root writes, flatten null slots drifted from classic behavior, and GraphQL 17 `default.value`
  input defaults were not coerced like explicit values.

  ### What was fixed
  - Plan-time execute facts: context documents, leaves, reuse, merge / hydrate, delegated documents,
    and root fields.
  - Lazy variable coerce / wire passthrough; reuse `info.variableValues` when present.
  - Lean wire plus plan-stamped `reuseFrom` and lean syncTopo schedule (prefetch-aware).
  - Smaller hop documents via same-type flatten and tighter `__typename`.
  - Internal plan rename to `QueryPlan` (not a public breaking change).
  - Share compiled hydrate fragment bodies across spread wrappers.
  - Stamp client-variable sources on delegated binds (no unrelated same-named wire fallback).
  - Keep union reentry merge keys under member inline fragments.
  - Reject invalid subscription / mutation variables before subscribe or root writes.
  - Match classic flatten null-slot fidelity; coerce GraphQL 17 `default.value` like explicit
    inputs.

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
