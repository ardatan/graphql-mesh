---
'@graphql-tools/stitch': patch
---

Keep the rest of the result when an entity request fails

When a request for entities of one type was rejected, for example by a network failure or a timeout,
`execute` on a stitched schema returned `null` for every root field. With `getBackboneExecutorBySchema`,
mutations and queries with `@include` or `@skip` threw. Now only the fields that depend on the failed
request are `null`, each with the original error at its path. `data` is still `null` when a non-null
field fails all the way up to the root.

- A later request that needs a value of the failed request, as its key or through `@requires`, is no
  longer sent with that value missing. Its fields are `null` with the original error. Before, a subgraph
  could return data that was built from `undefined`.
- After a failed request, later mutation fields run when the `null` stops at a nullable field. They do
  not run when `data` becomes `null`.
- When a response has errors but no data, `execute` reports the error on each field that is `null`
  because of it. Items of a list share one error.
