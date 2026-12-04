---
"@graphql-mesh/plugin-response-cache": patch
---

Fix `@cacheControl` `PRIVATE` scope enforcement on aliased fields and honor `@cacheControl` on `INTERFACE` and `UNION` types in `@graphql-mesh/plugin-response-cache`.

- Inspect the selected GraphQL query operation AST (including reachable named fragments and `@skip`/`@include`) by schema field name rather than response keys, so aliased `PRIVATE` fields (e.g. `{ product { secret: costPrice } }`) and concrete `PRIVATE` fields selected through an interface are not cached without a session.
- Enforce `scope: PRIVATE` when a selected field returns a `PRIVATE` `OBJECT`, `INTERFACE`, or `UNION` (including when it resolves to `null`), or implements a `PRIVATE` interface field.
- Apply `maxAge` from `@cacheControl` on `INTERFACE` and `UNION` return types (and inherited interface fields) consistently whether or not `__typename` is selected, ignoring `NaN` configured TTLs while keeping `0` valid.
- Memoize visited named fragments per operation walk and reset per-context execution state at the start of `onExecute` for `SCHEMA_RELOAD` retries.

### Rollout note for shared persistent caches

This fix blocks writing new anonymous cache entries for `PRIVATE` fields, without changing the `response-cache:` storage prefix. If you run a shared persistent cache backend (such as Redis) and use `@cacheControl(scope: PRIVATE)` or `scopePerSchemaCoordinate` with long or infinite TTLs, entries written by older instances can still be served on cache lookup (`onParams`) or HTTP `304` (`onRequest`) until they expire. Stop old writers and flush existing `response-cache:*` entries in the shared cache before serving traffic with the upgraded instances.
