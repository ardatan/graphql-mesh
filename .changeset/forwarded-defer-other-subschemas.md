---
'@graphql-tools/batch-execute': patch
'@graphql-tools/delegate': patch
'@graphql-tools/stitch': patch
---

Keep all data when `@defer` or `@stream` is forwarded to a subgraph

With `defer: true` on a subschema, a deferred fragment could only return fields of that subschema. In `{ part(id: 1) { id ... @defer { weight price } } }`, where `price` comes from another subgraph, `price` was `null` without an error. Now the first subgraph still defers `weight`, and Stitching loads `price` by key while it waits. This also works in lists, nested objects and mutations.

With `defer: true` on a subschema, `{ part(id: 1) { id ... @defer { tags @stream(initialCount: 1) } } }` returned an empty list for `tags`. Now it returns every item. If the list is `null` or fails in the subgraph, the result shows that instead of an empty list.

With `defer: true` on a subschema, `{ parts @stream(initialCount: 1) { id linked @stream { name } } }` lost items of `linked` and could add `null` items to `parts`. Now the subgraph streams only `parts`. It returns the nested list together with each part, and Stitching streams that list to the client.

A `@stream` list that Stitching loads by key from a subschema with `defer: true` was cut to its first items, as in `{ part { name offers @stream(initialCount: 1) } }` when `offers` comes from that subschema. Stitching now requests the whole list and streams it to the client.

When Stitching forwards `@defer` to a local schema, a later streamed item that fails still reports its error, and each streamed item is converted with the gateway type before the result is completed. Two batched local requests that both use `@defer` still return the first payload before the deferred fields finish.
