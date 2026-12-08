---
"@graphql-mesh/fusion-runtime": major
"@graphql-tools/delegate": major
"@graphql-tools/federation": major
"@graphql-tools/stitch": major
---

Stitched Query and Mutation execution uses the planned backbone executor

### Why
Resolve-time mergeFields and leftover merge plans made stitched execution harder to reason about and extend (Federation context hops, @resolveTo, subscriptions). Planning once into Fetch / Parallel / Sequence / Island / BatchFetch dataflow gives one execution model for Mesh gateways.

### What changed
- Query and Mutation on the stitch path plan once, then run the backbone executor. Field resolution uses a slim defaultMergedResolver (alias / external value + local hydration). onStitchedSchema root overrides are planned as Islands.
- stitchSchemas stays generic: optional onStitchedSchema runs immediately before shared backbone root proxies install. No federation filter inside stitch. Progressive override prefers the per-request gateway label bag on context when present; otherwise the backbone evaluates stitchingInfo.handleProgressiveOverride against stitchingInfo.overrideLabels.
- Federation getStitchingOptionsFromSupergraphSdl sets onStitchedSchema to filterInternalFieldsAndTypes then the user hook.
- Shared-root Parallel subgraph errors that explain a hole in the merged object are surfaced through root proxying into graphql-js. Internal CRITICAL_ERROR / speculative @provides probe failures stay off successful partial results.
- Subscriptions, @defer, @stream, and full SDL introspection (__schema / __type) still use schema execute until those operations are planned end-to-end.
- @pubsubPublish result handling and the join__Graph name map live in @graphql-mesh/fusion-runtime (executor wrap + helpers).

### Migration
No public stitchSchemas option rename for the common path. Prefer onStitchedSchema for post-stitch schema hooks instead of replacing root field resolvers after stitch. Consumers that depended on resolve-time mergeFields behavior should validate Query/Mutation results after upgrading. Major bumps apply to @graphql-tools/stitch, @graphql-tools/delegate, @graphql-tools/federation, and @graphql-mesh/fusion-runtime (>=1.0.0 packages).
