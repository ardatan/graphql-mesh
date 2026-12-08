---
"@graphql-mesh/plugin-response-cache": patch
---

Response cache PRIVATE scope and schema coordinate selectors

### Why
Aliased PRIVATE fields and @cacheControl on INTERFACE / UNION types could be cached without a session when the plugin inspected response keys. TTL maps also needed both Spec Schema Coordinates and Mesh selectors such as Query.*.

### What changed
- PRIVATE scope is enforced by inspecting the selected operation AST by schema field name (including fragments and @skip/@include), so aliased PRIVATE fields and concrete PRIVATE fields through interfaces are not cached without a session.
- scope: PRIVATE is enforced when a selected field returns a PRIVATE OBJECT, INTERFACE, or UNION (including null), or implements a PRIVATE interface field. maxAge from INTERFACE / UNION @cacheControl applies consistently.
- ttlPerCoordinate / ttlPerSchemaCoordinate keep Mesh selectors such as Query.* alongside Spec coordinates (Type, Type.field). The lowest matching TTL wins.

### Migration
```ts
// Prefer Spec coordinates when naming one element; Mesh selectors still work
responseCaching: {
  ttlPerSchemaCoordinate: {
    'Query.*': 10_000,
    'Query.me': 0,
  },
}
```

Flush shared persistent response-cache:* entries after upgrading if aliased PRIVATE fields may already be cached globally.
