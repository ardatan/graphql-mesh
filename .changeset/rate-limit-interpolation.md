---
'@graphql-mesh/plugin-rate-limit': minor
'@graphql-mesh/types': minor
'@graphql-mesh/transform-rate-limit': minor
---

Rate-limit identity and message templates use the shared Mesh string interpolator with `args` and request-backed context, so `{$args...}`, `{$context...}`, `{$env...}`, `{$request.headers...->first}`, and `??` / `?!` work. The `rate-limit` spec adds optional `@rateLimit(identifier:)` for the full bucket key (prefer over legacy `identityArgs`). Optional YAML `message` is supported on rate-limit config.

### Migration

Legacy `{context.x}` / `{args.x}` identifier templates and `@rateLimit(identityArgs:)` keep working. Prefer:

```yaml
# Before
identifier: '{context.userId}'

# After
identifier: '{$request.headers.authorization->first ?? $request.headers["x-forwarded-for"]->first}:{$args.id}'
message: 'Too many calls for {$args.id}'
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

Messages use the same args, context, env and request header interpolation as identifiers, including `??` / `?!` fallbacks. Select explicit safe values for this client-facing text. The resolved bucket key is not available as a special message variable, and the default error no longer echoes it. Replace message templates that used `{id}` with an explicit safe field such as `{$args.id}`.
