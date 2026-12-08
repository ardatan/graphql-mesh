---
'@graphql-mesh/json-selection': minor
'@graphql-mesh/transport-connect': minor
'@graphql-mesh/fusion-composition': minor
'@graphql-tools/stitch': patch
---

Connect entity `$batch`: real list batching for type-level `@connect` entity refs (not per-key GET dedup).

When HTTP mappings use `$batch` (path, `queryParams`, `body`, or header `value`), Mesh coalesces same-tick `resolveReference` / stub fills into one HTTP call. `$batch` mappings see unique-by-key representations (`vars.batch` / `projectBatchVar`); duplicate stubs still rematch to the same row. `batch: { maxSize: N }` chunks that list. List `selection` is rematched by the `$batch` key fields. DataLoader only schedules same-tick coalesce (`cache: false`).

Type-level `$this` path templates (example: `GET: "/products/{$this.id}"`) stay N HTTP calls for N distinct refs. Mixing `$batch` with `$this`, field-level `$batch`, or keys absent from `selection` is rejected. `$batch` no longer falls back to `$this` when `vars.batch` is missing.

`projectBatchVar` / `batchFieldPathsFromJsonSelection` live in `@graphql-mesh/json-selection`; stitch `@resolveTo` reuses them. Shared batch helpers also live there: dangerous-key-aware `deepGetPath`, `stableBatchArgsIdentity`, `BatchSettings` / `chunkByMaxSize` / `validateBatchMaxSize`, and `collectConnectHttpMappingStrings` (Connect detect + composition validate). `BatchSettingsInput` is defined with the other Mesh `@connect` inputs in `@graphql-mesh/transport-connect`. Stitch `@resolveTo` has no `batch.maxSize` yet (BatchFetch still sends one subgraph call per group); adopting the shared settings there is a follow-up. OData `POST /$batch` coalescing is unchanged.

### Migration

0.x minor. Schemas that accidentally used `$batch.id` while relying on `$this` fallback need either `$this` (N HTTP per entity) or a real batch endpoint plus list `selection` that includes the key fields. Add `batch: { maxSize: N }` when the upstream limits page size. `entity: true` is not required for type-level `$batch` (that flag is Query-field entity resolvers only).
