---
'@graphql-tools/stitch': patch
---

Keep BatchFetch alias restore maps aligned when `valuesFromResults` reorders entities, drop a merged-root sibling error once another subgraph fills everything that failed, look up entities by their real merge key when a client alias such as `id: email` covers it, keep the later shared-root scalar when payloads only partially overlap, and restore a `__proto__` response key as an own property.
