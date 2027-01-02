# @graphql-mesh/subgraph

## 0.1.11

### Patch Changes

#### dependencies updates:

[#10373](https://github.com/ardatan/graphql-mesh/pull/10373) · [`10026a0`](https://github.com/ardatan/graphql-mesh/commit/10026a004d89a58556a963fe374ecc8a327868dd) · Thanks [@dependabot](https://github.com/apps/dependabot)

- Updated dependency [`@apollo/subgraph@^2.17.2` ↗︎](https://www.npmjs.com/package/@apollo/subgraph/v/2.17.2) (from `^2.17.1`, in `dependencies`)

#### dependencies updates:

[#10403](https://github.com/ardatan/graphql-mesh/pull/10403) · [`771be13`](https://github.com/ardatan/graphql-mesh/commit/771be13a5d3d447f99f4f5202a729cefa0a5b5da) · Thanks [@dependabot](https://github.com/apps/dependabot)

- Updated dependency [`@graphql-tools/schema@^11.0.12` ↗︎](https://www.npmjs.com/package/@graphql-tools/schema/v/11.0.12) (from `^11.0.11`, in `dependencies`)

#### Updated dependencies

[`5906ffc`](https://github.com/ardatan/graphql-mesh/commit/5906ffce52503ff0fd53b26a3b3d6d3d515c21a5) · [`10026a0`](https://github.com/ardatan/graphql-mesh/commit/10026a004d89a58556a963fe374ecc8a327868dd) · [`f1ab847`](https://github.com/ardatan/graphql-mesh/commit/f1ab847fba9ee9adccc65e10b3ebc46051400ef3) · [`771be13`](https://github.com/ardatan/graphql-mesh/commit/771be13a5d3d447f99f4f5202a729cefa0a5b5da) · [`771be13`](https://github.com/ardatan/graphql-mesh/commit/771be13a5d3d447f99f4f5202a729cefa0a5b5da) · [`addfd26`](https://github.com/ardatan/graphql-mesh/commit/addfd2613657d77b48782e74d39e156a6a7a0e9c) · [`514ee70`](https://github.com/ardatan/graphql-mesh/commit/514ee7054e348c99b3cc7bdf003d16daecbc4afc) · [`addfd26`](https://github.com/ardatan/graphql-mesh/commit/addfd2613657d77b48782e74d39e156a6a7a0e9c) · [`9c8a0f0`](https://github.com/ardatan/graphql-mesh/commit/9c8a0f0392a16a0b58d5235eacdd8b8e455e7c3e) · [`4c30047`](https://github.com/ardatan/graphql-mesh/commit/4c3004712cdf35c7279b7b9d87222cb7c64cbdf2) · [`eeeb396`](https://github.com/ardatan/graphql-mesh/commit/eeeb39620f2418d9c4a8963f40a1afbb69493f35) · [`addfd26`](https://github.com/ardatan/graphql-mesh/commit/addfd2613657d77b48782e74d39e156a6a7a0e9c)

- `@graphql-mesh/transport-connect@0.14.4`
- `@graphql-mesh/utils@0.108.8`
- `@graphql-tools/delegate@14.0.10`
- `@graphql-tools/wrap@12.0.11`

## 0.1.10

### Patch Changes

#### Republish without `workspace:` dependency ranges

[#10328](https://github.com/ardatan/graphql-mesh/pull/10328) · [`e341261`](https://github.com/ardatan/graphql-mesh/commit/e341261a5c127bdb9b0ba0678200f40ef3fa4de2) · Thanks [@ardatan](https://github.com/ardatan)

The previous version was published with Yarn `workspace:` ranges in its `package.json`. Installs
failed with `Workspace not found`, including installs of packages that depend on it, such as
`@graphql-tools/stitch`.

#### Updated dependencies

[`e341261`](https://github.com/ardatan/graphql-mesh/commit/e341261a5c127bdb9b0ba0678200f40ef3fa4de2)

- `@graphql-mesh/transport-common@2.0.9`
- `@graphql-tools/delegate@14.0.9`
- `@graphql-tools/wrap@12.0.10`

## 0.1.9

### Patch Changes

#### dependencies updates:

[#10309](https://github.com/ardatan/graphql-mesh/pull/10309) · [`5ec47bd`](https://github.com/ardatan/graphql-mesh/commit/5ec47bdc8e0cafdfa753c60969f0101da361df7d) · Thanks [@dependabot](https://github.com/apps/dependabot)

- Updated dependency [`@graphql-tools/schema@^11.0.11` ↗︎](https://www.npmjs.com/package/@graphql-tools/schema/v/11.0.11) (from `^11.0.10`, in `dependencies`)

#### Updated dependencies

[`5ec47bd`](https://github.com/ardatan/graphql-mesh/commit/5ec47bdc8e0cafdfa753c60969f0101da361df7d) · [`5ec47bd`](https://github.com/ardatan/graphql-mesh/commit/5ec47bdc8e0cafdfa753c60969f0101da361df7d) · [`5ec47bd`](https://github.com/ardatan/graphql-mesh/commit/5ec47bdc8e0cafdfa753c60969f0101da361df7d)

- `@graphql-mesh/transport-common@2.0.8`
- `@graphql-tools/delegate@14.0.8`
- `@graphql-tools/wrap@12.0.9`

## 0.1.8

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
[`703c714`](https://github.com/ardatan/graphql-mesh/commit/703c714c3ce05098616867e2df9591e511b0dc40)
·
[`703c714`](https://github.com/ardatan/graphql-mesh/commit/703c714c3ce05098616867e2df9591e511b0dc40)
·
[`5855ae7`](https://github.com/ardatan/graphql-mesh/commit/5855ae7c961d9ffbf672cabf43fa1fcbc06012ff)

- `@graphql-mesh/json-selection@0.1.4`
- `@graphql-mesh/transport-common@2.0.7`
- `@graphql-mesh/transport-connect@0.14.3`
- `@graphql-mesh/types@0.108.3`
- `@graphql-mesh/utils@0.108.7`
- `@graphql-tools/delegate@14.0.7`
- `@graphql-tools/wrap@12.0.8`
- `@graphql-mesh/string-interpolation@0.6.5`

## 0.1.7

### Patch Changes

#### dependencies updates:

[#10267](https://github.com/ardatan/graphql-mesh/pull/10267) ·
[`b4d2735`](https://github.com/ardatan/graphql-mesh/commit/b4d27356372daffff1a64d5f412c0c53dea05bec)
· Thanks [@ardatan](https://github.com/ardatan)

- Updated dependency
  [`@graphql-hive/pubsub@^3.0.1` ↗︎](https://www.npmjs.com/package/@graphql-hive/pubsub/v/3.0.1)
  (from `^3.0.0`, in `dependencies`)

#### dependencies updates:

[#10267](https://github.com/ardatan/graphql-mesh/pull/10267) ·
[`b4d2735`](https://github.com/ardatan/graphql-mesh/commit/b4d27356372daffff1a64d5f412c0c53dea05bec)
· Thanks [@ardatan](https://github.com/ardatan)

- Updated dependency
  [`@graphql-hive/pubsub@^3.0.1` ↗︎](https://www.npmjs.com/package/@graphql-hive/pubsub/v/3.0.1)
  (from `^3.0.0`, in `dependencies`)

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
·
[`b4d2735`](https://github.com/ardatan/graphql-mesh/commit/b4d27356372daffff1a64d5f412c0c53dea05bec)
·
[`b4d2735`](https://github.com/ardatan/graphql-mesh/commit/b4d27356372daffff1a64d5f412c0c53dea05bec)
·
[`6812da0`](https://github.com/ardatan/graphql-mesh/commit/6812da0c48b4dfcbe1e50e44396277829f9a8d09)

- `@graphql-mesh/transport-common@2.0.6`
- `@graphql-mesh/types@0.108.2`
- `@graphql-mesh/utils@0.108.6`
- `@graphql-tools/delegate@14.0.6`
- `@graphql-mesh/transport-connect@0.14.2`
- `@graphql-tools/wrap@12.0.7`

## 0.1.6

### Patch Changes

- Updated dependencies
  [[`ae16378`](https://github.com/ardatan/graphql-mesh/commit/ae16378da44fa81793097dd2c0a2f79765c9b912),
  [`bedcda1`](https://github.com/ardatan/graphql-mesh/commit/bedcda1447b0dd9190609334535598fa7077b554)]:
  - @graphql-mesh/transport-connect@0.14.0
  - @graphql-tools/delegate@14.0.5
  - @graphql-tools/wrap@12.0.6

## 0.1.5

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

- Updated dependencies
  [[`49a1281`](https://github.com/ardatan/graphql-mesh/commit/49a1281248b8f2f96c0234690e96397c2811e296),
  [`49a1281`](https://github.com/ardatan/graphql-mesh/commit/49a1281248b8f2f96c0234690e96397c2811e296),
  [`e6e0cfb`](https://github.com/ardatan/graphql-mesh/commit/e6e0cfb6e94f79494829b719c7242307f1098bbb),
  [`b2f2a0e`](https://github.com/ardatan/graphql-mesh/commit/b2f2a0e28f2935e42c5681b5ffea0023cca83991)]:
  - @graphql-mesh/transport-connect@0.13.5
  - @graphql-mesh/utils@0.108.4
  - @graphql-mesh/json-selection@0.1.3
  - @graphql-tools/delegate@14.0.4
  - @graphql-tools/wrap@12.0.5
  - @graphql-mesh/string-interpolation@0.6.4
  - @graphql-mesh/transport-common@2.0.5

## 0.1.4

### Patch Changes

- [#10126](https://github.com/ardatan/graphql-mesh/pull/10126)
  [`97706e4`](https://github.com/ardatan/graphql-mesh/commit/97706e4952e98ddb0fb0489b9273ab3d21d35f97)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency [`tslib@^2.9.1` ↗︎](https://www.npmjs.com/package/tslib/v/2.9.1) (from
    `^2.4.0`, in `dependencies`)

- [#10136](https://github.com/ardatan/graphql-mesh/pull/10136)
  [`69e1973`](https://github.com/ardatan/graphql-mesh/commit/69e1973a713a97742d40bad1c5ec884f59fe8b8f)
  Thanks [@ardatan](https://github.com/ardatan)! - Hive Gateway 3.1 alignment for Mesh stitching,
  federation compose, HTTP subgraph execution, and subgraph entity entry points.

  `@graphql-tools/stitch`:

  - Planning: Pass 3 cross-wave same-subgraph densify for BatchFetch and Fetch, keep Federation
    `@provides` external leaves on the providing hop, and skip nested entity Fetches when the
    uniquely owning subgraph already returns those leaves.
  - Omit `@requires` edges when the subgraph has no resolvable `@key`.
  - Wrap narrowed `@join__field(type:)` `@provides` selections in typed inline fragments.
  - Prefetch leaf-only entity HTTP for mixed root and nested flatten paths once root producers
    complete, seeding entity reuse so nested wiring can avoid a second upstream round-trip without
    raising hop count. Prefetch waits for hops that supply an entity key the Fetch does not select
    itself.
  - Keep computed and `@requires` leaves out of the producer-served set, and keep `@provides` leaves
    when the entity-boundary selection is wrapped in an inline fragment.
  - Wire projection: skip response-path array allocation on the first pass, project into plain
    objects, use `Object.hasOwn`, cache merge-key field names, and classify parent merge keys in one
    pass on the entity-batch path. Function fields and abstract `resolveType` or `isTypeOf`
    callbacks re-project with response paths before they run.
  - Cache each hop subschema's transformed schema and entity field maps so reuse snapshots skip
    repeated type lookups on the warm execute path.
  - Capture hot ESM bindings once on the backbone execute path (fetch, entity reuse, dataflow).
  - Capture remaining hot projection and reuse bindings once, and probe annotated objects with
    own-property checks so warm execute skips repeated prototype walks.

  `@graphql-tools/delegate`:

  - Capture hot OBJECT_SUBSCHEMA and merge-field bindings once, and use own-property probes on
    annotated objects, so the warm execute path skips repeated export getters and prototype walks.

  `@graphql-tools/federation`:

  - Composition and planning support for resolvable-key `@requires` gating and narrowed `@provides`
    typing used by the stitch planner above.

  `@graphql-tools/executor-http`:

  - Import `disposeAbortSignal` from `@graphql-hive/signal` directly (no soft optional call) and set
    Node engines to `>=22.18.0` for `@graphql-hive/signal@3.1.0`.
  - Skip allocating a lazy `response.headers` getter on subgraph HTTP responses when
    `exposeHTTPDetailsInExtensions` is off. Error paths still keep status, statusText, and body.

  `@graphql-mesh/subgraph`:

  - `@lookup` resolveReference builds a Query-field-shaped ResolveInfo for the lookup field
    (including every applicable entity fragment) so Gateway 3.1+ `serveSubgraph` / encapsulate +
    HTTP transport can delegate without emptying the operation.
  - Wire singleton Mesh `@merge` entity entry fields into `_entities` `resolveReference`, including
    multi-key selection from the representation, nested `argsExpr` objects, and preference for an
    entry whose key is present on the representation.

- Updated dependencies
  [[`97706e4`](https://github.com/ardatan/graphql-mesh/commit/97706e4952e98ddb0fb0489b9273ab3d21d35f97),
  [`97706e4`](https://github.com/ardatan/graphql-mesh/commit/97706e4952e98ddb0fb0489b9273ab3d21d35f97),
  [`69e1973`](https://github.com/ardatan/graphql-mesh/commit/69e1973a713a97742d40bad1c5ec884f59fe8b8f),
  [`97706e4`](https://github.com/ardatan/graphql-mesh/commit/97706e4952e98ddb0fb0489b9273ab3d21d35f97),
  [`69e1973`](https://github.com/ardatan/graphql-mesh/commit/69e1973a713a97742d40bad1c5ec884f59fe8b8f),
  [`97706e4`](https://github.com/ardatan/graphql-mesh/commit/97706e4952e98ddb0fb0489b9273ab3d21d35f97),
  [`97706e4`](https://github.com/ardatan/graphql-mesh/commit/97706e4952e98ddb0fb0489b9273ab3d21d35f97),
  [`69e1973`](https://github.com/ardatan/graphql-mesh/commit/69e1973a713a97742d40bad1c5ec884f59fe8b8f)]:
  - @graphql-mesh/json-selection@0.1.2
  - @graphql-mesh/string-interpolation@0.6.3
  - @graphql-mesh/transport-common@2.0.4
  - @graphql-mesh/transport-connect@0.13.4
  - @graphql-mesh/types@0.108.1
  - @graphql-mesh/utils@0.108.3
  - @graphql-tools/delegate@14.0.3
  - @graphql-tools/wrap@12.0.4

## 0.1.3

### Patch Changes

- Updated dependencies
  [[`7ad5f24`](https://github.com/ardatan/graphql-mesh/commit/7ad5f24875f4affde1b8303e39706b53a074feff),
  [`5d1b95f`](https://github.com/ardatan/graphql-mesh/commit/5d1b95f82298e6581eadb063320b31f716a5e3b1)]:
  - @graphql-mesh/utils@0.108.2
  - @graphql-mesh/json-selection@0.1.1
  - @graphql-mesh/transport-common@2.0.3
  - @graphql-tools/delegate@14.0.2
  - @graphql-mesh/string-interpolation@0.6.2
  - @graphql-mesh/transport-connect@0.13.3
  - @graphql-tools/wrap@12.0.3

## 0.1.2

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

- Updated dependencies
  [[`a5bef5c`](https://github.com/ardatan/graphql-mesh/commit/a5bef5c5660394ad0555169170a9cc843da39288)]:
  - @graphql-mesh/transport-connect@0.13.2

## 0.1.1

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
  - @graphql-mesh/transport-connect@0.13.1
  - @graphql-mesh/utils@0.108.1
  - @graphql-tools/delegate@14.0.1
  - @graphql-tools/wrap@12.0.2

## 0.1.0

### Minor Changes

- [#9880](https://github.com/ardatan/graphql-mesh/pull/9880)
  [`35bbe79`](https://github.com/ardatan/graphql-mesh/commit/35bbe799444f9a152c00767440109bbe9fb056bd)
  Thanks [@ardatan](https://github.com/ardatan)! - Add @graphql-mesh/subgraph with
  buildSubgraphSchema

  ### Why

  Authors need one entrypoint that turns Mesh subgraph SDL into an executable Federation subgraph
  for Apollo Router / Hive Gateway without hand-wiring transports and entity resolvers.

  ### What changed

  buildSubgraphSchema accepts { typeDefs, resolvers }, an array of modules, or bare Mesh SDL, plus
  Mesh runtime options (fetch, pubsub, transports, ...) in the second argument. Transports wire
  directive execution automatically; Federation Spec draft @lookup / @is / @internal become entity
  resolvers for Query._entities; Query._service { sdl } is installed.

  ### Migration

  ```ts
  import { buildSubgraphSchema } from '@graphql-mesh/subgraph'
  import { createYoga } from 'graphql-yoga'

  const schema = await buildSubgraphSchema(typeDefs, { pubsub, fetch })
  const yoga = createYoga({ schema })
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

### Patch Changes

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
  [[`c36d9b8`](https://github.com/ardatan/graphql-mesh/commit/c36d9b8930c971558cd7471c67edf0b3783d808c),
  [`f52707b`](https://github.com/ardatan/graphql-mesh/commit/f52707b55a1f57c83d912de0aab15e9dd7d2d362),
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f),
  [`a53fcc3`](https://github.com/ardatan/graphql-mesh/commit/a53fcc3243dcbe9c401a0f529122cf7358f13716),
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
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f),
  [`02a1042`](https://github.com/ardatan/graphql-mesh/commit/02a1042ea6d9f95bff12f4b5e44b0b4802ad7e2f),
  [`a86eacb`](https://github.com/ardatan/graphql-mesh/commit/a86eacb12e47e8d343a771d5d27fbcb452070ca1)]:
  - @graphql-tools/delegate@14.0.0
  - @graphql-mesh/transport-connect@0.13.0
  - @graphql-mesh/types@0.108.0
  - @graphql-mesh/utils@0.108.0
  - @graphql-mesh/json-selection@0.1.0
  - @graphql-mesh/string-interpolation@0.6.0
  - @graphql-mesh/transport-common@2.0.1
  - @graphql-tools/wrap@12.0.1
