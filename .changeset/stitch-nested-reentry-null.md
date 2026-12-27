---
'@graphql-tools/stitch': patch
---

Fetch every field of an entity that appears again below another entity. For
`topProducts { reviews { author { name reviews { product { reviews { id } } } } } }`, the innermost
`product.reviews` came back as `null` without an error. The planner cut the inner product down to its
key, and planned no other fetch for the fields it had cut.
