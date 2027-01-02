---
'@graphql-tools/delegate': patch
---

Give deferred resolvers the parent they get without `@defer`

A deferred field on a local executable schema could run with a parent that held only the fields selected outside `@defer`. A resolver that reads another parent field then returned the wrong value, with no error. Stitching now sends `@defer` to that schema, so the resolver runs on the object the schema returned. The first payload still does not wait for a slow deferred field. If the same fragment also selects fields of another subschema, Stitching loads those by key.

A list streamed at the root, such as `{ users @stream(initialCount: 1) { id ... @defer { nick } } }`, does not forward `@defer`. Stitching requests `nick` with the rest of that item, so the resolver still sees `name`.

A subschema with its own `executor`, without `defer: true` and without type merging, now receives the deferred fields together with the rest of the selection. The parent is complete. The first payload waits for those fields, because Stitching cannot assume that executor can stream `@defer`. Set `defer: true` when the executor can stream, and the first payload does not wait.
