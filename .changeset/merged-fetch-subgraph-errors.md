---
'@graphql-tools/stitch': patch
'@graphql-tools/delegate': patch
---

Report subgraph errors from merged entity fetches

When a stitched schema ran through a normal `execute`, errors from an entity request that serves two
or more types were dropped. In `{ user { score } product { rank } }`, a failing `score` resolver gave
`score: null` and no error, or only a generic non-null error.

The original error, with its message and extensions, is now reported at the path of the field in the
client's query. Queries that silently returned `null` can now also return `errors`. The data and the
requests to the subgraphs do not change.

`getBackboneExecutorBySchema` also no longer returns internal paths such as `_entities.0.score` or
`_e0` for these errors. An error that cannot be matched to one field has no path. A failed merged
request keeps its original error and no longer gets the `DOWNSTREAM_SERVICE_ERROR` code.
