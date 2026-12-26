---
'@graphql-tools/stitch': patch
---

Return `null` instead of omitting a root field when every subgraph that shares it returns `null` without an error.
