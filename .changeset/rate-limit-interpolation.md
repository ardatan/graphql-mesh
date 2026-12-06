---
'@graphql-mesh/plugin-rate-limit': minor
'@graphql-mesh/types': minor
'@graphql-mesh/transform-rate-limit': minor
---

Rate-limit identity and message templates use the shared Mesh string interpolator with `args` and request-backed context, so `{$args...}`, `{$context...}`, `{$env...}`, `{$request.headers...->first}`, and `??` / `?!` work. The `rate-limit` spec adds optional `@rateLimit(identifier:)` for the full bucket key (prefer over legacy `identityArgs`). Optional YAML `message` is supported on rate-limit config.

### Migration

No breaking changes. Legacy `{context.x}` / `{args.x}` templates and `@rateLimit(identityArgs:)` keep working. Prefer:

```yaml
# Before
identifier: '{context.userId}'

# After
identifier: '{$request.headers.authorization->first ?? $request.headers["x-forwarded-for"]->first}:{$args.id}'
message: 'Too many calls for {$id}'
```

```graphql
# Before
@rateLimit(max: 10, window: "1s", identityArgs: ["q"])

# After (identifier is the whole bucket key; include viewer identity)
@rateLimit(
  max: 10
  window: "1s"
  identifier: "{$request.headers.authorization->first ?? $request.headers['x-forwarded-for']->first}:{$args.q}"
  message: "Too many searches for {$id}"
)
```
