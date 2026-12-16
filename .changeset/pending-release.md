---
'@omnigraph/json-schema': minor
'@omnigraph/openapi': patch
'@omnigraph/raml': patch
'@graphql-mesh/fusion-composition': patch
'@graphql-mesh/fusion-runtime': patch
'@graphql-mesh/json-selection': patch
'@graphql-mesh/plugin-rate-limit': patch
'@graphql-mesh/subgraph': patch
'@graphql-mesh/utils': patch
'@graphql-tools/batch-delegate': patch
'@graphql-tools/batch-execute': patch
'@graphql-tools/delegate': patch
'@graphql-tools/executor-common': patch
'@graphql-tools/executor-http': patch
'@graphql-tools/federation': patch
'@graphql-tools/stitch': patch
'@graphql-tools/wrap': patch
---

## Connect self-ref cycles (`@omnigraph/json-schema` minor; OpenAPI/RAML and Mesh composition patch)

### What was wrong

Direct JSON Schema / OpenAPI self-refs such as `User.friends: [User]` hit the Connect selection cycle / `visited` limit. The nest was omitted from `@connect(selection:)`, so gateway validation failed on unresolved connector fields.

### What was fixed

- Auto-Connect roots rewrite those fields to scalar-leaf wrapper types (for example `User_friends`) and map `friends { id name }` in the parent selection so the nest stays printable.
- Schema filters that mark source fields `@inaccessible` also hide matching leaves on generated wrappers and strip them from nested `@connect(selection:)` maps.
- Wrapper provenance stays in-memory only on the live schema (`meshConnectCycleOf` and related extensions). Type renames remap that metadata. No public GraphQL directive is emitted for wrappers.

### Migration

Generated SDL changes the field type from the cycling object to a wrapper with scalar leaves. Operations that assumed `friends: [User]` (or relied on a missing nest) must follow the wrapper shape:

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

Introspection shows `User_friends` (or `User_friendsN` when that name is already taken). OpenAPI and RAML loaders pick this up through the shared JSON Schema path. Mesh composition transforms keep filter / rename behavior aligned with the wrappers.

## Connectors enum and null parity (`@omnigraph/json-schema`, `@graphql-mesh/json-selection`)

### What was wrong

After the transport-connect cutover, remapped enums and some null parents were wrong on the wire and in GraphQL results:

- Request bodies sent GraphQL enum names such as `"_30"` instead of JSON Schema values such as `30`.
- Plain `oneOf` unions used bare `$`, so response enums did not remap after `@enum` strip.
- Missing or null enum fields could resolve to the string field name.
- Missing nested objects became `{ leaf: null }` instead of GraphQL `null`.

### What was fixed

- Request bodies bake GraphQL-to-JSON enum remaps with `->match` (same idea as path / query).
- Plain `oneOf` unions expand member field selections (including enum `->match`).
- Response enum fallback arms use `[@, @]` so missing or null enums resolve to null.
- Nested object subselection on a missing or null parent stays `null`.

### Migration

- Upstream bodies with remapped enums again receive JSON Schema values (for example `30`). If clients or mocks adapted to the broken `"_30"` form on 0.113.x, switch them back.
- Clients that treated a missing nested object as a truthy `{ leaf: null }` object must use null checks again (`if (address)` is false when the parent is absent).
- `format: date` inputs stay calendar date strings (`YYYY-MM-DD`). The old transport-rest rewrite to midnight UTC (`T00:00:00.000Z`) is not restored; use `format: date-time` when the upstream expects a DateTime.

## PubSub `$this` parent binding (`json-selection`, `subgraph`, `utils`, Mesh runtime, stitch)

### What was wrong

`@pubsubPublish` / `@pubsubOperation` JSONSelection `$this` pointed at the bus payload or field result. That disagreed with `@connect` and the pubsub spec, where `$this` is the GraphQL parent.

### What was fixed

`$this` binds to the GraphQL parent. The selection root (`$` / bare paths) remains the payload or field result. `$args` is unchanged.

### Migration

If a `selection` relied on the previous incorrect `$this.foo` meaning a payload key, use `$.foo` for a standalone value projection (same idea as legacy `result: "foo"`). Bare `foo` is an object-map field (Connect top-level form, for example `id title: name`), not a value projection. Keep `$this` paths only for the GraphQL parent.

```graphql
# Before (incorrect: $this meant payload)
@pubsubPublish(topic: "user", selection: "id: $this.id")

# After (payload key via $; $this is GraphQL parent when needed)
@pubsubPublish(topic: "user", selection: "id: $.id")
@pubsubPublish(topic: "user-{$this.tenant}", selection: "id: $.id")
```

## Rate-limit `$this` on nested fields (`@graphql-mesh/plugin-rate-limit`)

### What was wrong

Nested `@rateLimit` identifier and message templates that used `$this` (or `this` / `root`) read the operation root value, so buckets and messages did not key off the parent object.

### What was fixed

Nested fields bind `$this` to the parent object when the field resolves. Root fields still use the operation root value and keep the pre-execution check.

```graphql
type User {
  id: ID!
  secret: String
    @rateLimit(max: 1, window: "1m", identifier: "{$this.id}", message: "Limited {$this.id}")
}
```

For `{ users { secret } }` with parents `{ id: "a" }` and `{ id: "b" }`, each user gets its own bucket (`a` / `b`), not a single bucket from `rootValue`.

## Raw response byte invalidation (`@graphql-tools/executor-common`)

### What was wrong

`getRawResponseBytes` kept the original JSON bytes after a plugin assigned `errors` or `extensions`. Consumers that forward the complete envelope could resend a body that omitted those plugin changes.

### What was fixed

Setting any result field (not only `data`) clears the cached bytes so forwarders fall back to the updated result.

```ts
const { result } = createRawExecutionResult(bytes)
result.errors = [new GraphQLError('blocked')]
// Before: getRawResponseBytes(result) still returned the original bytes
// After: getRawResponseBytes(result) is undefined; serialize from result instead
```

## Skip upload scan when there are no files (executor-http, delegate, stitch, batch-execute, batch-delegate)

### What was wrong

HTTP execution always walked variables for uploads, even on entity / merge hops whose variables came from subgraph JSON with no files.

### What was fixed

- Set `noFiles: true` on an `ExecutionRequest` whose variables the caller built without uploads. `@graphql-tools/executor-http` then sends JSON without an upload walk. The flag is a normal request property, so object spreads used by request transforms keep it.
- Mesh stitch sets `noFiles` on backbone entity / batch merge hops when the hop binds no client variables. Classic merge resolvers leave the upload scan on by default; callers may pass `noFiles: true` on `delegateToSchema` / `batchDelegateToSchema` when they know the finalized request is upload-free.
- When Hive Gateway batches same-tick subgraph hops, `mergeRequests` keeps `noFiles` only if every request in the batch opted in. Classic `batchDelegateToSchema` shared DataLoaders AND `noFiles` the same way across keys in one batch, so a marked call cannot suppress the upload scan for an unmarked peer.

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
  noFiles: true,
})

batchDelegateToSchema({
  schema,
  operation,
  fieldName,
  key,
  argsFromKeys,
  context,
  info,
  noFiles: true,
})
```

`ExecutionRequest.noFiles` is also honored when calling an HTTP executor directly.

## Stitch plan-time facts and coerce follow-ups (stitch, delegate, federation, wrap)

### What was wrong

Per-request AST walks rebuilt hop documents, projection, and variable bags on the hot path. Deferred plan / coerce gaps remained after the QueryPlan work: hydrate fragment bodies were recompiled per spread, delegated binds could pick unrelated same-named wire variables, union reentry could drop member merge keys, invalid subscription / mutation variables reached subscribe or root writes, flatten null slots drifted from classic behavior, and GraphQL 17 `default.value` input defaults were not coerced like explicit values.

### What was fixed

- Plan-time execute facts: context documents, leaves, reuse, merge / hydrate, delegated documents, and root fields.
- Lazy variable coerce / wire passthrough; reuse `info.variableValues` when present.
- Lean wire plus plan-stamped `reuseFrom` and lean syncTopo schedule (prefetch-aware).
- Smaller hop documents via same-type flatten and tighter `__typename`.
- Internal plan rename to `QueryPlan` (not a public breaking change).
- Share compiled hydrate fragment bodies across spread wrappers.
- Stamp client-variable sources on delegated binds (no unrelated same-named wire fallback).
- Keep union reentry merge keys under member inline fragments.
- Reject invalid subscription / mutation variables before subscribe or root writes.
- Match classic flatten null-slot fidelity; coerce GraphQL 17 `default.value` like explicit inputs.
