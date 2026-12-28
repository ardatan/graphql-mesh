---
'@graphql-tools/delegate': patch
---

Load fields of other subgraphs inside a `@defer` that Stitching forwards

With `defer: true` on a subschema, a deferred fragment could only return fields of that subschema. In `{ part(id: 1) { id ... @defer { weight price } } }`, where `price` comes from another subgraph, `price` was `null` without an error. Now the first subgraph still defers `weight`, and Stitching loads `price` by key while it waits. This also works in lists, nested objects and mutations.
