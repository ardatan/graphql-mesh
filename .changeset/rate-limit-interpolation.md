---
"@graphql-mesh/plugin-rate-limit": minor
---

Rate-limit identifiers and messages use Mesh string interpolation

### Why
Rate-limit bucket keys and messages need the same {$args...} / {$context...} / {$env...} / {$request.headers...} and ?? / ?! helpers as the rest of Mesh.

### What changed
Plugin options and @rateLimit directives interpolate identifiers and messages. The directive adds optional identifier: String for the full bucket key. Plugin options support optional message. Legacy YAML config and the v0 transform are unchanged.

### Migration
```graphql
type Query {
  expensive: String
    @rateLimit(identifier: "{$request.headers.x-api-key->first ?? "anon"}", message: "Slow down")
}
```
