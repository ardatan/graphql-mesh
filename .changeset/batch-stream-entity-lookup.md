---
'@graphql-tools/batch-delegate': patch
'@graphql-tools/delegate': patch
---

Do not copy `@stream` from a client list field onto a batched entity lookup

A query such as `{ part { makers @stream(initialCount: 1) { title } } }` could send `makersByIds(ids: $ids) @stream(initialCount: 1)` when `Maker` is loaded with a batched merge. The lookup then streamed, and the merged list came back empty or null. The entity request now asks for the full list, and the gateway streams that list to the client.

When the same field is selected more than once, such as `{ user { id } user { name } }`, the batched request keeps every selection. `name` is no longer dropped.

A nested `@stream` list loaded by `batchDelegateToSchema` keeps every item. A batched object that also has a field error still receives its deferred fields. Callers that pass the same `selectionSet` share one batch even when their own selections differ. `loadMany` with the same key twice reports each error at that key's own path.
