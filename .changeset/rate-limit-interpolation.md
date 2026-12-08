---
'@graphql-mesh/plugin-rate-limit': minor
---

Rate-limit identifiers and messages use the shared Mesh string interpolator with field args and
request-backed context. `{$args...}`, `{$context...}`, `{$env...}`, `{$request.headers...->first}`,
and `??` / `?!` work in both plugin options and `@rateLimit` directives. The directive adds optional
`identifier: String` for the full bucket key. Plugin options have their own types and support
optional `message`; legacy YAML config and the v0 transform are unchanged.

### Migration

Legacy `{context.x}` / `{args.x}` identifier templates and `@rateLimit(identityArgs:)` keep working.
Prefer:

```ts
// Before, in a plugin field config
const before = { identifier: '{context.userId}' }

// After
const after = {
  identifier:
    '{$request.headers.authorization->first ?? $request.headers["x-forwarded-for"]->first}:{$args.id}',
  message: 'Too many calls for {$args.id}'
}
```

```graphql
# Before
@rateLimit(max: 10, window: "1s", identityArgs: ["q"])

# After (identifier is the whole bucket key; include viewer identity)
@rateLimit(
  max: 10
  window: "1s"
  identifier: "{$request.headers.authorization->first ?? $request.headers['x-forwarded-for']->first}:{$args.q}"
  message: "Too many searches for {$args.q}"
)
```

Messages use the same args, context, env and request header interpolation as identifiers, including
`??` / `?!` fallbacks. Select explicit safe values for this client-facing text. The resolved bucket
key is not available as a special message variable, and the default error no longer echoes it.
Replace message templates that used `{id}` with an explicit safe field such as `{$args.id}`.

An explicit `identifier` now determines the entire bucket key for a field. Default caller identity
and `identityArgs` are not appended to it. Include viewer identity and every argument that should
separate quotas in the template. Without `identifier`, existing caller identification and
`identityArgs` still apply.

Stored cache keys now use SHA-256 digests so authorization credentials are not stored in plain text.
Existing counters start fresh on upgrade and old entries expire with their configured TTL.

Rate limit preflight now inspects at most 10000 selections while expanding fragments.
Requests exceeding this budget return `RATE_LIMIT_QUERY_TOO_COMPLEX` with HTTP status 400
before any resolver runs or quota is charged. Split such operations into smaller requests.
Repeated response fields are deduplicated by their resolved bucket identity, argument cost and
response path, so different argument buckets cannot bypass their limits.
