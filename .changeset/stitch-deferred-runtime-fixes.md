---
'@graphql-tools/stitch': patch
---

Keep BatchFetch alias restore maps aligned when `valuesFromResults` reorders entities, drop a merged-root sibling error when another subgraph already filled the overlapping field, keep the later shared-root scalar when payloads only partially overlap, and restore a `__proto__` response key as an own property.
