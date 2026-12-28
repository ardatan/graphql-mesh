---
'@graphql-tools/stitch': patch
---

Leave an entity out of a combined subgraph request when its key was not selected. An `@include` or
`@skip` condition can switch off the key together with the fields that need it. Stitching still sent the
entity as `{ "__typename": "Book" }`, and a subgraph that rejects this could make the fields of all
other entities in the same request `null`.
