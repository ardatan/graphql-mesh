---
'@graphql-tools/stitch': patch
'@graphql-tools/delegate': patch
---

Report subgraph errors from merged entity fetches

When Stitching ran a schema through a normal `execute`, errors from an entity request that serves two
or more types were dropped. In `{ user { score } product { rank } }`, a failing `score` resolver gave
`score: null` and no error, or only a generic non-null error.

The original error, with its message and extensions, is now reported at the path of the field in the
client's query. Queries that silently returned `null` can now also return `errors`. The data and the
requests to the subgraphs do not change.

`getBackboneExecutorBySchema` also no longer returns internal paths such as `_entities.0.score` or
`_e0` for these errors. An error that cannot be matched to one field or entity has no path. This also
covers a custom `valuesFromResults` that reorders the results, which could put an error on the wrong
entity. A `null` row gets an entity only when exactly one is left over. A dropped row stays without a
path, even when one field remains.

**Changed error code:** `getBackboneExecutorBySchema` no longer sets `extensions.code` to
`DOWNSTREAM_SERVICE_ERROR`, or `extensions.serviceName`, when a request for entities of two or more
types fails as a whole. It only did so when the executor of the subgraph threw an error that is not a
`GraphQLError`, for example a network error, and only for some queries, such as those with `@include`
or `@skip`. Such a failure is now reported once per affected field, with the original `message` and
the `path` of the field. Use those to detect it. If you need a code, throw a `GraphQLError` with
`extensions.code` from the executor. That code is kept.
