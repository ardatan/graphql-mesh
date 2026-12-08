---
'@graphql-tools/stitch': minor
'@graphql-mesh/fusion-composition': minor
'@graphql-mesh/fusion-runtime': patch
'@graphql-mesh/json-selection': patch
'@graphql-mesh/utils': minor
'@graphql-mesh/config': patch
'@graphql-mesh/types': patch
---

`@resolveTo` on the stitch backbone accepts JSONSelection on `sourceArgs` / `args` and `additionalArgs`: a string value is evaluated with `applySelection` from `@graphql-mesh/json-selection` (`$this`, `$batch`, and related roots). Classic object maps (`{ id: "{root.id}" }`) stay supported and are compiled to the same JSONSelection path at plan time when every leaf is a safe pure placeholder (nested objects of those placeholders included), so execute and dependency inference share one evaluator. Scalar literals, mixed interpolator text, modifiers, defaults, JSON pointers, `{info...}`, and array-valued args keep the classic `stringInterpolator` path. A separate `resultSelection: JSONSelection` arg maps remote payload fields onto the gateway selection. Classic `keyField`, `keysArg`, `result`, `resultType`, `valueKeyField`, and `filterBy` still work.

Preferred short argument names (aliases of the classic forms):

- `subgraph` for `sourceName`
- `coordinate` for a plain schema coordinate `Type.field` (replaces `sourceTypeName` + `sourceFieldName`; Mesh parses it without depending on graphql-js `parseSchemaCoordinate`, and rejects bare types, `Type.field(arg:)`, and `@directive` forms)
- `args` for `sourceArgs`

Old names keep working. Setting both an old name and its new counterpart is a planning / composition error. `additionalArgs` is unchanged for compatibility and is not part of the new naming. Readers (plan, compose validation, legacy additionalResolvers) go through one normalizer so old and new forms produce identical configs.

String `sourceArgs` / `args` that reference `$batch` plan `BatchFetch` hops. Those hops dedupe on every mapped `$batch` field (including brace leaves such as `$batch { authorId locale }` and `$batch.author { id name }`), pack classic `keysArg` when present, wait on `$batch` and `$this` input paths, and reject `$this` inside `resultSelection` (Fetch-only). Plan-time dependency inference also walks `$this.<path> { ... }` nested leaves so request-body-style args do not need `requiredSelectionSet` for those projections. A join key is inferred from `$batch.path`, `$batch.path { singleLeaf }`, or a single-field `$batch { key }`; multi-leaf `$batch { ... }` without an unambiguous key requires explicit `keyField`. When `requiredSelectionSet` isolates a parent field under an `__mesh_rss_*` alias, JSONSelection `$this` / `$batch` references (including nested brace paths) remap onto that alias the same way classic `{root.*}` templates do. JSON `resultSelection` rewrites nested client fields into the remote selection (including under shorthand parents), injects `valueKeyField` after that rewrite, applies dotted batch `resultSelection` per row, and peels `$.rows { ... }` envelopes before keyed matching.

Composition stamps companion `JSONSelection` / `ResolveToSourceArgs` scalars as needed (using `String` for `resultSelection` when `JSONSelection` is already a non-scalar application type), validates string JSONSelection args and short-name aliases, and the federation runtime companion `@resolveTo` definition includes `subgraph`, `coordinate`, `args`, `resultSelection`, and `valueKeyField`.

In `@graphql-mesh/json-selection`, `->map` / `->filter` arguments bind `@` to the transformed element while `$` stays the enclosing payload. The stitch `resultSelection` scanner collects `$` paths as outer remote fields and ignores `@` paths.

Migration: no action required for existing configs. Prefer the short form for new configs:

```graphql
reviews: [Review]
  @resolveTo(
    subgraph: "Reviews"
    coordinate: "Query.reviewsByProduct"
    args: "productId: $this.id first: 10"
  )
```

Prefer string JSONSelection for argument mapping (`id: $this.id`); treat the object form as the classic equivalent. Use `$batch` inside string `args` / `sourceArgs` for batch hops, or keep `keyField` + `keysArg`. Single-field `$batch { key }` can omit `keyField`; multi-field brace `$batch { a b }` needs `keyField` (or a unique `$batch.path`). Nested `$this.path { ... }` / `$batch.path { ... }` leaves are fetched automatically. Use `resultSelection` for JSONSelection result mapping; keep `result` / `resultType` for dotted paths. String `additionalArgs` on non-batch Fetch hops are not carried into the fetch node yet; use an object map or a batch hop. Avoid mixing `$this` and `$batch` in the same `args` / `sourceArgs` selection (plan-time error).
