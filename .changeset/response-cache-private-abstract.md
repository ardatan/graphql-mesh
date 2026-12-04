---
"@graphql-mesh/plugin-response-cache": patch
---

Fix `@cacheControl` `PRIVATE` scope enforcement on aliased fields and honor `@cacheControl` on `INTERFACE` and `UNION` types in `@graphql-mesh/plugin-response-cache`.

- Inspect the selected GraphQL query operation AST (including reachable named fragments and `@skip`/`@include`) by schema field name rather than response keys, so aliased `PRIVATE` fields (e.g. `{ product { secret: costPrice } }`) are not cached without a session.
- Enforce `scope: PRIVATE` when a selected field returns a `PRIVATE` `OBJECT`, `INTERFACE`, or `UNION` (including when it resolves to `null`), or implements a `PRIVATE` interface field.
- Apply `maxAge` from `@cacheControl` on `INTERFACE` and `UNION` return types (and inherited interface fields) consistently whether or not `__typename` is selected.
