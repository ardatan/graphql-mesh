---
'@graphql-tools/delegate': patch
---

Keep all data when a streamed root list contains another `@stream` or `@defer`

With `defer: true` on a subschema, `{ parts @stream(initialCount: 1) { id linked @stream { name } } }` lost items of `linked` and could add `null` items to `parts`. Now the subgraph streams only `parts`. It returns the nested list together with each part, and Mesh streams that list to the client.
