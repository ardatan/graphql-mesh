---
"@graphql-mesh/fusion-composition": minor
"@graphql-mesh/plugin-response-cache": minor
---

Support the Federation v2.12 `@cacheTag` directive in Mesh Compose and `@graphql-mesh/plugin-response-cache`.

- `@graphql-mesh/fusion-composition`: accept `@cacheTag` imported via `@link(url: "https://specs.apollo.dev/federation/v2.12", import: ["@cacheTag"])` (through `v2.14`, including aliased and namespaced forms), validate locations (Query root fields and resolvable `@key` entity types), `@key` field coverage, and `{$args.*}` / `{$key.*}` format placeholders, and propagate `@cacheTag` to the supergraph as `@join__directive(graphs: [...], name: "cacheTag", args: { format: "..." })` together with `@link(url: "https://specs.apollo.dev/cacheTag/v0.1", for: EXECUTION)`. Importing `@cacheTag` from `federation/v2.11` or earlier, or from Mesh `cache/v0.1` / `core/v0.1`, is rejected; `cache/v0.1` remains focused on `@cacheControl`.
- `@graphql-mesh/plugin-response-cache`: read `@cacheTag` directives from executable and stitched supergraph schemas, evaluate static, `{$args.*}`, and `{$key.*}` tags (injecting and stripping any unselected key fields during execution), index cached responses by tag in `KeyValueCache`, auto-invalidate entity tags on mutations when `invalidateViaMutation` is not disabled, and export `invalidateResponseCacheByTags(cache, tags)` for explicit tag-based invalidation.

### Migration

No breaking changes for existing schemas or response-cache configurations. To adopt `@cacheTag`, link `https://specs.apollo.dev/federation/v2.12` (or later) with `import: ["@key", "@cacheTag"]` in subgraphs, re-compose the supergraph, and call `invalidateResponseCacheByTags(cache, tags)` from `@graphql-mesh/plugin-response-cache` when invalidating cached responses by tag.
