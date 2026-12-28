---
'@graphql-tools/stitch': patch
---

Report subgraph errors only on fields that the client selected

One request to a subgraph can load an entity for several places in a query, and Mesh adds keys and
required fields of its own. When such a field failed, the error could name a field that the client
never asked for, or get lost.

An error now always has a path from the client's query, and the error of a field that Mesh added
appears on the client field that became `null` because of it. For example, `postage` needs `weight`
from another subgraph. When `weight` fails in `{ book { postage } }`, the error is now at
`book.postage`.

**What you will notice:**

- `execute` reports more errors. It returned `null` without an error when a key or a required field
  failed, or when a failed non-null field emptied an entity that is also used elsewhere in the query.
- `getBackboneExecutorBySchema` reports fewer errors on paths that the client did not select. In
  `{ user { score } users { name } }`, with both fields in one subgraph, a failing `score` no longer
  gives a second error at `users.0.score`. It also reports a few errors of custom merge fields that
  were lost.
- If the failed field is itself selected, its error is not repeated on the fields that depend on it.

The data and the requests to the subgraphs do not change. If you match errors by `path`, a failed key
or required field now has the path of the selected field, not of the key.
