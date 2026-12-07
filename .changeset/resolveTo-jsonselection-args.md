---
'@graphql-tools/stitch': minor
'@graphql-mesh/fusion-composition': minor
'@graphql-mesh/fusion-runtime': patch
'@graphql-mesh/json-selection': patch
---

`@resolveTo` on the stitch backbone accepts JSONSelection on `sourceArgs` and `additionalArgs`: a string value is evaluated with `applySelection` from `@graphql-mesh/json-selection` (`$this`, `$batch`, and related roots); an object value keeps the classic nested `{root.*}` map. A separate `resultSelection: JSONSelection` arg maps remote payload fields onto the gateway selection. Classic `keyField`, `keysArg`, `additionalArgs` object maps, `result`, `resultType`, `valueKeyField`, and `filterBy` still work.

String `sourceArgs` that reference `$batch` plan `BatchFetch` hops. Those hops dedupe on every mapped `$batch.path`, pack classic `keysArg` when present, wait on `$batch` and `$this` input paths, and reject `$this` inside `resultSelection` (Fetch-only). When `requiredSelectionSet` isolates a parent field under an `__mesh_rss_*` alias, JSONSelection `$this` / `$batch` references remap onto that alias the same way classic `{root.*}` templates do. JSON `resultSelection` rewrites nested client fields into the remote selection (including under shorthand parents), injects `valueKeyField` after that rewrite, applies dotted batch `resultSelection` per row, and peels `$.rows { … }` envelopes before keyed matching.

Composition stamps companion `JSONSelection` / `ResolveToSourceArgs` scalars as needed (using `String` for `resultSelection` when `JSONSelection` is already a non-scalar application type), validates string JSONSelection args, and the federation runtime companion `@resolveTo` definition includes `resultSelection` and `valueKeyField`.

In `@graphql-mesh/json-selection`, `->map` / `->filter` arguments bind `@` to the transformed element while `$` stays the enclosing payload. The stitch `resultSelection` scanner collects `$` paths as outer remote fields and ignores `@` paths.

Migration: existing object-map `sourceArgs` / `additionalArgs` and classic batch args keep working. Prefer string JSONSelection for new configs. Use `$batch` inside string `sourceArgs` for batch hops, or keep `keyField` + `keysArg`. Use `resultSelection` for JSONSelection result mapping; keep `result` / `resultType` for dotted paths. String `additionalArgs` on non-batch Fetch hops are not carried into the fetch node yet; use an object map or a batch hop. Avoid mixing `$this` and `$batch` in the same `sourceArgs` selection (plan-time error).
