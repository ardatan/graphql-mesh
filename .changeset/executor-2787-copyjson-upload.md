---
"@graphql-tools/executor-common": patch
"@graphql-tools/executor-http": patch
---

Less CPU per shared subgraph HTTP hop

### Why
Shared inflight HTTP executor consumers paid structuredClone and multipart scanning costs on ordinary JSON variable bags.

### What changed
- copyJson is exported from @graphql-tools/executor-common for a plain JSON deep copy. Shared inflight consumers of @graphql-tools/executor-http use it for data; the last consumer keeps the original.
- Variables are scanned for uploads before extractFiles clones them, so ordinary JSON variable bags skip multipart work.
- When @graphql-hive/signal exposes disposeAbortSignal, the HTTP executor releases the combined request signal once a non-streaming result is in.

### Migration
No consumer API change for typical Mesh/Hive Gateway setups. Import copyJson from @graphql-tools/executor-common if you previously deep-cloned subgraph JSON by hand in the same hot path.
