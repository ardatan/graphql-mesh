# @graphql-tools/executor-common

## 2.1.2

### Patch Changes

#### dependencies updates:

[#10281](https://github.com/ardatan/graphql-mesh/pull/10281) ·
[`703c714`](https://github.com/ardatan/graphql-mesh/commit/703c714c3ce05098616867e2df9591e511b0dc40)
· Thanks [@dependabot](https://github.com/apps/dependabot)

- Updated dependency
  [`@graphql-tools/utils@^13.2.4` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/13.2.4)
  (from `^13.2.3`, in `dependencies`)

## 2.1.1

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

## 2.1.0

### Minor Changes

- [#10115](https://github.com/ardatan/graphql-mesh/pull/10115)
  [`3411adf`](https://github.com/ardatan/graphql-mesh/commit/3411adfa0f661a80ebec601f2863c8804ed6c31e)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - Use `requestRawResponse` to opt in to raw
  bytes for successful JSON responses from the HTTP executor. Read them with `getRawResponseBytes`,
  or access the execution result fields to parse the response on demand. Deduplicated requests share
  the bytes and parse independent results when needed.

### Patch Changes

- [#10115](https://github.com/ardatan/graphql-mesh/pull/10115)
  [`3411adf`](https://github.com/ardatan/graphql-mesh/commit/3411adfa0f661a80ebec601f2863c8804ed6c31e)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - dependencies updates:
  - Added dependency
    [`@whatwg-node/fetch@^0.12.1` ↗︎](https://www.npmjs.com/package/@whatwg-node/fetch/v/0.12.1) (to
    `dependencies`)

## 2.0.1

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

- [#9870](https://github.com/ardatan/graphql-mesh/pull/9870)
  [`4be0ced`](https://github.com/ardatan/graphql-mesh/commit/4be0cedc3d15c6cdd8db91334f9edfee2c99783e)
  Thanks [@ardatan](https://github.com/ardatan)! - Less CPU per shared subgraph HTTP hop

  ### Why

  Shared inflight HTTP executor consumers paid structuredClone and multipart scanning costs on
  ordinary JSON variable bags.

  ### What changed
  - copyJson is exported from @graphql-tools/executor-common for a plain JSON deep copy. Shared
    inflight consumers of @graphql-tools/executor-http use it for data; the last consumer keeps the
    original.
  - Variables are scanned for uploads before extractFiles clones them, so ordinary JSON variable
    bags skip multipart work.
  - When @graphql-hive/signal exposes disposeAbortSignal, the HTTP executor releases the combined
    request signal once a non-streaming result is in.

  ### Migration

  No consumer API change for typical Mesh/Hive Gateway setups. Import copyJson from
  @graphql-tools/executor-common if you previously deep-cloned subgraph JSON by hand in the same hot
  path.

## 2.0.0

### Major Changes

- [#2670](https://github.com/graphql-hive/gateway/pull/2670)
  [`1204709`](https://github.com/graphql-hive/gateway/commit/12047092208631559c48d147d861815d63d953c2)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - Drop GraphQL v15 (and older) support. Only
  GraphQL v16 and v17 are supported now.

  Upgrade to `graphql@^16` or `graphql@^17`. Hive Gateway packages require `graphql@^16.9.0` or
  later.

  `@graphql-tools/stitch` no longer reads legacy `#` comment descriptions (`commentDescriptions`,
  removed in GraphQL v16) from type definitions; use string descriptions (`"""..."""`) instead.

- [#2670](https://github.com/graphql-hive/gateway/pull/2670)
  [`1204709`](https://github.com/graphql-hive/gateway/commit/12047092208631559c48d147d861815d63d953c2)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - Drop Node.js 20 support. The minimum
  supported Node.js version is now 22.15.0.

  Upgrade to Node.js 22.15.0 or later.

- [#2670](https://github.com/graphql-hive/gateway/pull/2670)
  [`1204709`](https://github.com/graphql-hive/gateway/commit/12047092208631559c48d147d861815d63d953c2)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - Align with GraphQL Yoga 6 / GraphQL Tools
  majors / whatwg-node: stop using removed helpers.

  | Removed                                        | Replacement                                                                               |
  | ---------------------------------------------- | ----------------------------------------------------------------------------------------- |
  | `createGraphQLError`                           | `new GraphQLError(...)`                                                                   |
  | `YogaLogger` / `createLogger` / `yoga.logger`  | `Logger` / `yoga.log`                                                                     |
  | `crypto` from `@whatwg-node/fetch`             | platform `crypto` (Node >=22.15); Gateway still exposes it on `fetchAPI` for Yoga 5 peers |
  | `mapMaybePromise` and related utils re-exports | `@whatwg-node/promise-helpers` (`handleMaybePromise`, …)                                  |
  | `createDeferred` / `createDeferredPromise`     | `Promise.withResolvers()`                                                                 |

  See [graphql-tools#8515](https://github.com/ardatan/graphql-tools/pull/8515) and
  [yoga#4623](https://github.com/graphql-hive/graphql-yoga/pull/4623).

## 1.1.1

### Patch Changes

- [`e288224`](https://github.com/graphql-hive/gateway/commit/e28822460e2189e3b1e112bf2ad9072d68c01f90)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - dependencies updates:

  - Updated dependency
    [`@graphql-tools/utils@^12.1.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/12.1.0)
    (from `^12.0.1`, in `dependencies`)

## 1.1.0

### Minor Changes

- [#2604](https://github.com/graphql-hive/gateway/pull/2604)
  [`ee4cc07`](https://github.com/graphql-hive/gateway/commit/ee4cc07097926293a8628c075a264e272cad8830)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - Support GraphQL 16 with @graphql-tools/utils
  v12

  Preserves GraphQL 16 compatibility while upgrading to `@graphql-tools/utils` v12,
  `@graphql-tools/executor` v2, and the compatible `@graphql-tools/schema` and
  `@graphql-tools/merge` releases. Consumers now receive consistent resolver and execution request
  types without conflicts between different GraphQL Tools versions.

  Stitched and delegated operations handle the new executor variable result shape correctly,
  including variables used by directives. Resolver execution also supports the executor's
  cancellation and asynchronous work helpers while remaining compatible with the GraphQL 16
  `GraphQLResolveInfo` API.

### Patch Changes

- [#2604](https://github.com/graphql-hive/gateway/pull/2604)
  [`ee4cc07`](https://github.com/graphql-hive/gateway/commit/ee4cc07097926293a8628c075a264e272cad8830)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - dependencies updates:

  - Updated dependency
    [`@graphql-tools/utils@^12.0.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/12.0.1)
    (from `^11.0.0`, in `dependencies`)

## 1.0.6

### Patch Changes

- [#1842](https://github.com/graphql-hive/gateway/pull/1842)
  [`93aa767`](https://github.com/graphql-hive/gateway/commit/93aa76755afc93085280646fb7cb14e6d02b4a7f)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:

  - Updated dependency
    [`@graphql-tools/utils@^11.0.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/11.0.0)
    (from `^10.10.3`, in `dependencies`)

## 1.0.5

### Patch Changes

- [#1691](https://github.com/graphql-hive/gateway/pull/1691)
  [`7ecaf7e`](https://github.com/graphql-hive/gateway/commit/7ecaf7e8f658c4e4c1a91d1e8db3c1a8ceca51cb)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:

  - Updated dependency
    [`@graphql-tools/utils@^10.10.3` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.10.3)
    (from `^10.10.1`, in `dependencies`)

## 1.0.4

### Patch Changes

- [#1608](https://github.com/graphql-hive/gateway/pull/1608)
  [`9c789fb`](https://github.com/graphql-hive/gateway/commit/9c789fb11f6de80e781ff056cb5b98c548938bea)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:

  - Updated dependency
    [`@graphql-tools/utils@^10.10.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.10.1)
    (from `^10.9.1`, in `dependencies`)

- [#1662](https://github.com/graphql-hive/gateway/pull/1662)
  [`27789de`](https://github.com/graphql-hive/gateway/commit/27789de7967cb5299d471c00434591f309b978ff)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:

  - Updated dependency
    [`@graphql-tools/utils@^10.10.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.10.1)
    (from `^10.10.0`, in `dependencies`)

- [#1672](https://github.com/graphql-hive/gateway/pull/1672)
  [`3f6b99d`](https://github.com/graphql-hive/gateway/commit/3f6b99d152cbcc17d4ec3c97bc48dae452982151)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:

  - Updated dependency
    [`@envelop/core@^5.4.0` ↗︎](https://www.npmjs.com/package/@envelop/core/v/5.4.0) (from `^5.3.2`,
    in `dependencies`)

## 1.0.3

### Patch Changes

- [#1654](https://github.com/graphql-hive/gateway/pull/1654)
  [`efed5e0`](https://github.com/graphql-hive/gateway/commit/efed5e0c257edcacb51dae7f670c2026a747a851)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:

  - Updated dependency
    [`@graphql-tools/utils@^10.10.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.10.0)
    (from `^10.9.1`, in `dependencies`)

## 1.0.2

### Patch Changes

- [#1524](https://github.com/graphql-hive/gateway/pull/1524)
  [`d7b48a7`](https://github.com/graphql-hive/gateway/commit/d7b48a778344145478f0d3e1e1e188124181f0f2)
  Thanks [@enisdenjo](https://github.com/enisdenjo)! - dependencies updates:

  - Updated dependency
    [`@envelop/core@^5.3.2` ↗︎](https://www.npmjs.com/package/@envelop/core/v/5.3.2) (from `^5.3.1`,
    in `dependencies`)

## 1.0.1

### Patch Changes

- [#1452](https://github.com/graphql-hive/gateway/pull/1452)
  [`b0e5568`](https://github.com/graphql-hive/gateway/commit/b0e55688d4fc22d0bfbf664de52e78e9642d7014)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:

  - Updated dependency
    [`@envelop/core@^5.3.1` ↗︎](https://www.npmjs.com/package/@envelop/core/v/5.3.1) (from `^5.3.0`,
    in `dependencies`)

## 1.0.0

### Major Changes

- [#956](https://github.com/graphql-hive/gateway/pull/956)
  [`46d2661`](https://github.com/graphql-hive/gateway/commit/46d26615c2c3c5f936c1d1bca1d03b025c1ce86a)
  Thanks [@EmrysMyrddin](https://github.com/EmrysMyrddin)! - Drop Node 18 support

  Least supported Node version is now v20.

## 0.0.6

### Patch Changes

- [#1358](https://github.com/graphql-hive/gateway/pull/1358)
  [`8e37851`](https://github.com/graphql-hive/gateway/commit/8e3785194d97edbe82c7fce316104b81bb0362f1)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.9.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.9.1)
    (from `^10.9.0`, in `dependencies`)

## 0.0.5

### Patch Changes

- [#1321](https://github.com/graphql-hive/gateway/pull/1321)
  [`6215001`](https://github.com/graphql-hive/gateway/commit/6215001b1d650ad865331661532bcc4f7bad6b40)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@envelop/core@^5.3.0` ↗︎](https://www.npmjs.com/package/@envelop/core/v/5.3.0) (from `^5.2.3`,
    in `dependencies`)

- [#1344](https://github.com/graphql-hive/gateway/pull/1344)
  [`a71236d`](https://github.com/graphql-hive/gateway/commit/a71236d6ba356741bc85fe27757bea45576dcf1a)
  Thanks [@dependabot](https://github.com/apps/dependabot)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.9.0` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.9.0)
    (from `^10.8.1`, in `dependencies`)

## 0.0.4

### Patch Changes

- [#706](https://github.com/graphql-hive/gateway/pull/706)
  [`e393337`](https://github.com/graphql-hive/gateway/commit/e393337ecb40beffb79748b19b5aa8f2fd9197b7)
  Thanks [@EmrysMyrddin](https://github.com/EmrysMyrddin)! - dependencies updates:
  - Updated dependency
    [`@envelop/core@^5.2.3` ↗︎](https://www.npmjs.com/package/@envelop/core/v/5.2.3) (from `^5.1.0`,
    in `dependencies`)

## 0.0.3

### Patch Changes

- [#696](https://github.com/graphql-hive/gateway/pull/696)
  [`a289faa`](https://github.com/graphql-hive/gateway/commit/a289faae1469eb46f1458be341d21909fe5f8f8f)
  Thanks [@ardatan](https://github.com/ardatan)! - dependencies updates:
  - Updated dependency
    [`@envelop/core@^5.1.0` ↗︎](https://www.npmjs.com/package/@envelop/core/v/5.1.0) (from `^5.0.2`,
    in `dependencies`)

## 0.0.2

### Patch Changes

- [#620](https://github.com/graphql-hive/gateway/pull/620)
  [`d72209a`](https://github.com/graphql-hive/gateway/commit/d72209ad82ec53689f93ce5d81bfa52493919ad9)
  Thanks [@renovate](https://github.com/apps/renovate)! - dependencies updates:
  - Updated dependency
    [`@graphql-tools/utils@^10.8.1` ↗︎](https://www.npmjs.com/package/@graphql-tools/utils/v/10.8.1)
    (from `^10.7.0`, in `dependencies`)

## 0.0.1

### Patch Changes

- [#381](https://github.com/graphql-hive/gateway/pull/381)
  [`55eb1b4`](https://github.com/graphql-hive/gateway/commit/55eb1b4d14aec7b3e6c7bcf9f596bc01192d022c)
  Thanks [@ardatan](https://github.com/ardatan)! - This is a bugfix with some internal changes, no
  user action is needed. This bugfix and improvement is done to improve the stability of some
  components of the gateway;

  Like HMAC Upstream Signature plugin, different components of the gateway were using different ways
  of serializing the execution request. Some of them were ignoring `variables` if it is empty, some
  of not, this was causing the signature generation to be different for the same query. For example,
  it was working as expected in Proxy mode, but not working as expected in Federation Gateway mode.

  With this change, now we have a shared helper to serialize the upstream execution request with a
  memoized `print` function for query AST etc to have a consistent serialization so consistent
  signature generation for HMAC.

  For example instead of using `print`, you should use `defaultPrintFn` that memoizes `print`
  operation and also used the string version of it parsed before by Envelop/Yoga.

  ```diff
  -import { print } from 'graphql';
  -const query = print(parsedQuery);
  +import { defaultPrintFn } from '@graphql-tools/executor-common';
  +const query = defaultPrintFn(parsedQuery);
  ```

  Or instead of creating objects from `ExecutionRequest`, use `serializeExecutionRequest` helper.

  ```diff
  -const serializedRequest = {
  -  query: print(executionRequest.document),
  -  variables: executionRequest.variables,
  -  operationName: executionRequest.operationName,
  -  extensions: executionRequest.extensions,
  -};
  +import { serializeExecutionRequest } from '@graphql-tools/executor-common';
  +const serializedRequest = serializeExecutionRequest(executionRequest);
  ```
