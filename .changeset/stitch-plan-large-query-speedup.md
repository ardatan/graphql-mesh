---
'@graphql-tools/stitch': patch
---

Mesh stitch planning is faster on large queries. Merge-field lookup is indexed once per plan, flatten paths and requires/depends-on checks are reused per Fetch, and same-path entity coalesce only scans hops that can absorb. Plan shape and hop counts stay the same.
