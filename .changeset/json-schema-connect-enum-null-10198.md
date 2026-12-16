---
'@omnigraph/json-schema': patch
'@graphql-mesh/json-selection': patch
---

Fix Connectors enum and null handling for JSON Schema subgraphs after the transport-connect cutover.

- Request bodies bake GraphQL-to-JSON enum remaps with `->match` (same idea as path/query), so numeric enums go out as JSON values again (`30`, not `"_30"`).
- Plain `oneOf` unions expand member field selections (including enum `->match`) instead of bare `$`, so union responses remap enums after `@enum` is stripped.
- Response enum fallback arms use `[@, @]` so a missing or null enum field resolves to null instead of the string field name.
- Nested object subselection on a missing or null parent stays `null` (not `{ leaf: null }`).

### Migration

- Upstream request bodies with remapped enums again receive JSON Schema values (for example `30`). If you adapted clients or mocks to the broken `"_30"` wire form on 0.113.x, switch them back.
- Clients that treated a missing nested object as a truthy `{ leaf: null }` object must use null checks again (`if (address)` is false when the parent is absent).
- `format: date` inputs stay calendar date strings (`YYYY-MM-DD`). The old transport-rest rewrite to midnight UTC (`T00:00:00.000Z`) is not restored; use `format: date-time` when the upstream expects a DateTime.
