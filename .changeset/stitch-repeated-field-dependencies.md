---
'@graphql-tools/stitch': patch
---

Fix fields that were `null` without an error when a query selects the same field again with other
nested fields, as in `{ me { item { reviews { id } ... on Book { reviews { author { name } } } } } }`.
The request for `name` was sent before the one that returns the authors. The same could happen when
two requests to one subgraph waited for each other through a third one. A field with `@requires`
could get a wrong value for the same reason.

Also keep every place a request is needed for when two requests for the same type are joined.

Many queries now send fewer requests to subgraphs. Stitching leaves out a request when another one
already returns its fields, and joins requests to the same subgraph that can wait for each other.

Errors of a request that fetches several entities at once now name the fields of the query that
failed, such as `["any", 0, "stock"]`. Before, such an error could be missing or name the internal
`_entities` list.
