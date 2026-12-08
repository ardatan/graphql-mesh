---
'@graphql-mesh/json-selection': minor
'@graphql-mesh/transport-connect': minor
'@graphql-mesh/fusion-composition': minor
'@graphql-tools/stitch': patch
---

Connect entity `$batch`: real list batching for type-level `@connect` entity refs (not key dedup).

When HTTP mappings use `$batch` (path, `queryParams`, `body`, or header `value`), Mesh coalesces same-tick `resolveReference` / stub fills into one HTTP call whose mappings see the full representation list via `vars.batch` / `projectBatchVar` (example: `queryParams: "id: $batch.id"` becomes `?id=1&id=2`). `batch: { maxSize: N }` chunks that list. List `selection` is rematched by the `$batch` key fields; missing keys yield `null`. DataLoader is only the coalesce scheduler (`cache: false`); it does not replace list batching with per-key GETs.

Type-level `$this` path templates (example: `GET: "/products/{$this.id}"`) stay N HTTP calls for N distinct refs. Mixing `$batch` with `$this`, field-level `$batch`, or keys absent from `selection` is rejected. `$batch` no longer falls back to `$this` when `vars.batch` is missing.

`projectBatchVar` / `batchFieldPathsFromJsonSelection` live in `@graphql-mesh/json-selection`; stitch `@resolveTo` reuses them. OData `POST /$batch` coalescing is unchanged.

### Migration

0.x minor. Schemas that accidentally used `$batch.id` while relying on `$this` fallback need either `$this` (N HTTP per entity) or a real batch endpoint plus list `selection` that includes the key fields. Add `batch: { maxSize: N }` when the upstream limits page size. `entity: true` is not required for type-level `$batch` (that flag is Query-field entity resolvers only).
