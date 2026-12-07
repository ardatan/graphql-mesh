---
'@graphql-tools/stitch': minor
'@graphql-mesh/fusion-composition': minor
'@graphql-mesh/fusion-runtime': patch
'@graphql-mesh/json-selection': patch
---

`@resolveTo` on the stitch backbone accepts JSONSelection on the existing `sourceArgs` and `additionalArgs` scalars: a string value is evaluated with `applySelection` from `@graphql-mesh/json-selection`; an object value keeps the classic nested `{root.*}` map. String `additionalArgs` on non-batch Fetch hops are not carried into the fetch node yet; use an object map or a batch hop.

Batch hops use `$batch` inside a string `sourceArgs` selection (parent objects are passed as `$batch` at execute time). `valueKeyField` and the separate `resultSelection` arg are unchanged. Classic `keyField`, `keysArg`, `additionalArgs`, `result`, and `resultType` continue to work.

When `requiredSelectionSet` isolates a parent field under an `__mesh_rss_*` alias, JSONSelection `$this` / `$batch` parent references are remapped onto that alias the same way classic `{root.*}` templates are (inline shorthand keeps the original output key via `field: __mesh_rss_field`). JSON `$batch` execute dedupes parents on every mapped `$batch.path` field so rows that share a join key but differ on another mapped field stay distinct. Classic `keysArg` packing runs even when JSON sourceArgs are present. Batch hops wait on producers of every `$batch` input path and `$this` paths from JSON `additionalArgs`, not only `keyField`. Non-`$batch` JSON sourceArgs group classic batches by the evaluated per-parent args. JSON `resultSelection` rewrites nested client fields, retains `valueKeyField` through mapping, and survives Fetch absorb/merge rebuilds.

JSONSelection evaluation uses the shared `@graphql-mesh/json-selection` package.

Planner/executor follow-ups: classic batch waits on `$this` paths from string `sourceArgs`; JSON arg maps are cloned before object-template merges; dotted batch `resultSelection` applies per row; `valueKeyField` is injected after JSON result rewrite; nested remaps under shorthand result parents rewrite correctly; JSONSelection scanners stop at each mapping boundary. Inside `->map` / `->filter` arguments, `@` is the element and `$` stays the enclosing payload: the scanner still collects `$` paths as outer remote fields, while `@` paths add none. Behavior fix: the shared evaluator no longer rebinds `$` to the element in those methods.

Multi-field `$batch` hops use composite parent identity: unique join keys still match by `valueKeyField` (including under response reordering); duplicate join keys consume successive same-key rows in response order (including keyed nulls), assign one same-key list row per composite parent, and error when too few same-key rows arrive.
