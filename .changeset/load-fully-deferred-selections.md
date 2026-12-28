---
'@graphql-tools/delegate': patch
---

Fix `@defer` when nothing else is selected beside the deferred fields

`{ part { ... @defer { name } } }` failed with "The request must contain at least one operation", and a nested object whose fields were all deferred became `null`. Both now return the object in the first payload and the deferred fields after it.

Deferred fields were also `null`, without an error, when the query did not select the key of the object, or when Mesh has no way to load the type again. Mesh now adds the key to the first subgraph request. If the type cannot be loaded again, the subgraph returns the fields together with their parent, and Mesh still delivers them as deferred data. In subscriptions, this works for fields of the subgraph that serves the subscription. A subscription that only defers fields of other subgraphs still fails.

With `defer: true` on a subschema, mutations with `@defer` now return their data instead of `null`.
