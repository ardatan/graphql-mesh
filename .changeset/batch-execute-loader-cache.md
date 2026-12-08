---
'@graphql-tools/batch-execute': patch
---

Batching executor DataLoaders no longer cache requests by default. The cache key is the request
object itself, so the cache only retained every request and its result for the lifetime of the
context. For a subscription that is the whole subscription, so a subscription that fetches from
another subgraph on every event grew memory with each event. Pass `cache: true` in
`dataLoaderOptions` to keep the previous behavior.
