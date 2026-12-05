---
"@graphql-mesh/fusion-composition": minor
"@graphql-mesh/plugin-response-cache": minor
---

Support the Federation v2.12 `@cacheTag` directive in Mesh Compose and `@graphql-mesh/plugin-response-cache`.

- `@graphql-mesh/fusion-composition`: accept `@cacheTag` imported via `@link(url: "https://specs.apollo.dev/federation/v2.12", import: ["@cacheTag"])` (through `v2.14`, including `@`-prefixed aliased and namespaced forms), validate locations (Query root fields and resolvable `@key` entity types), `@key` field coverage, `{$args.*}` / `{$key.*}` format placeholders (including verifying `$args.*` still exist on merged supergraph Query fields), and propagate `@cacheTag` to the supergraph as `@join__directive(graphs: [...], name: "cacheTag", args: { format: "..." })` together with `@link(url: "https://specs.apollo.dev/cacheTag/v0.1", for: EXECUTION)`. Importing `@cacheTag` from `federation/v2.11` or earlier, or from Mesh `cache/v0.1` / `core/v0.1`, is rejected; `cache/v0.1` remains focused on `@cacheControl`.
- `@graphql-mesh/plugin-response-cache`: read `@cacheTag` directives from executable and stitched supergraph schemas, evaluate static, `{$args.*}`, and `{$key.*}` tags (injecting and stripping non-conflicting type-scoped key aliases during execution), index non-empty tags in `KeyValueCache` under a disjoint `$tag.` namespace with per-write ownership embedded in index key names (`::owner`) so invalidation deletes only the discovered generation without a get-then-delete race (legacy keys without `::` keep prior cleanup), consume pending tags before the first backend write to avoid Map leaks on synchronous set failures, skip empty rendered tags consistently on write and invalidation, auto-invalidate entity tags on mutations without masking committed mutation results on cache failures, and export `invalidateResponseCacheByTags(cache, tags)` for explicit tag-based invalidation.

### Migration

No breaking changes for existing schemas or response-cache configurations. To adopt `@cacheTag`, link `https://specs.apollo.dev/federation/v2.12` (or later) with `import: ["@key", "@cacheTag"]` in subgraphs, re-compose the supergraph, and call `invalidateResponseCacheByTags(cache, tags)` from `@graphql-mesh/plugin-response-cache` when invalidating cached responses by tag.
