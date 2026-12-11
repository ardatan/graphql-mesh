---
'@graphql-tools/stitch': patch
---

Skip response-path array allocation on the wire projection first pass (`!trackPaths`), matching Router allocation cuts (#1860) and router-runtime path tracking (#2816). Errors still re-project with full paths. Capture hot ESM bindings once in the projection walk to cut per-call export-getter overhead.
