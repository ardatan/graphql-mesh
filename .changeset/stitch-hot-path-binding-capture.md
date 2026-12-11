---
'@graphql-tools/stitch': patch
---

Capture hot ESM bindings once on the backbone execute path (fetch, entity reuse, dataflow) to cut per-call export-getter overhead under vitest benches.
