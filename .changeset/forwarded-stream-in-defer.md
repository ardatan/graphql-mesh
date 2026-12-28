---
'@graphql-tools/delegate': patch
'@graphql-tools/stitch': patch
---

Return the items of a `@stream` list inside a `@defer` that Stitching forwards

With `defer: true` on a subschema, `{ part(id: 1) { id ... @defer { tags @stream(initialCount: 1) } } }` returned an empty list for `tags`. Now it returns every item. If the list is `null` or fails in the subgraph, the result shows that instead of an empty list.
