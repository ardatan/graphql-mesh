---
'@graphql-mesh/json-selection': minor
'@graphql-mesh/transport-connect': minor
'@graphql-mesh/fusion-composition': minor
'@graphql-tools/stitch': patch
---

Connect entity `$batch`: coalesce type-level `@connect` entity refs into one HTTP call, key-based rematch, shared `projectBatchVar`, and `batch.maxSize` / composition checks.

Type-level `@connect` mappings may use `$batch` in path, `queryParams`, `body`, and headers. Mesh groups `resolveReference` / stub fills for that type into one request (chunked by `batch: { maxSize }`), sets `vars.batch` (no `$this` fallback), keeps list `selection` results, and rematches rows by the `$batch` key fields. Missing keys yield `null`. Mixing `$batch` with `$this`, field-level `$batch`, or keys absent from `selection` is rejected at process / composition time.

`projectBatchVar` / `batchFieldPathsFromJsonSelection` live in `@graphql-mesh/json-selection`; stitch `@resolveTo` reuses them.

OData `POST /$batch` coalescing is unchanged.

### Migration

0.x minor. Schemas that accidentally used `$batch.id` on type `@connect` while relying on `$this` fallback now need either `$this` (N+1 per entity) or a real batch endpoint plus list `selection` that includes the key fields. Add `batch: { maxSize: N }` when the upstream limits page size.
