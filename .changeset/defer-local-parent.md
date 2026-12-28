---
'@graphql-tools/delegate': patch
---

Give deferred resolvers the parent they get without `@defer`

A deferred field on a local executable schema could run with a parent that held only the fields selected outside `@defer`. A resolver that reads another parent field then returned the wrong value, with no error. Stitching now sends `@defer` to that schema, so the resolver runs on the object the schema returned. The first payload still does not wait for a slow deferred field.

A subschema with its own `executor` and without `defer: true` now receives the deferred fields together with the rest of the selection. The parent is complete. The first payload waits for those fields, because Stitching cannot assume that executor can stream `@defer`. Set `defer: true` when the executor can stream, and the first payload does not wait.

Subschemas that take part in type merging keep the earlier request shape. A deferred fragment that mixes a local field with a field of another subschema is not forwarded yet.
