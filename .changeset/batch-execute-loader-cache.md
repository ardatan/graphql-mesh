---
"@graphql-tools/batch-execute": patch
---

Batching executor DataLoaders no longer cache requests by default

### Why
The cache key was the request object itself, so the cache retained every request and result for the lifetime of the context. For a subscription that is the whole subscription, so a subscription that fetches from another subgraph on every event grew memory with each event.

### What changed
Batching executor DataLoaders default to cache: false. Pass cache: true in dataLoaderOptions to keep the previous behavior.

### Migration
```ts
// Before (implicit cache retained every request)
batchExecute(..., { dataLoaderOptions: {} })

// After: previous caching behavior is opt-in
batchExecute(..., { dataLoaderOptions: { cache: true } })
```
