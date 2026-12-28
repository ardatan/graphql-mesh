---
'@graphql-tools/stitch': patch
'@graphql-tools/delegate': patch
---

Fix fields that were `null` without an error when a query selects the same field again with other
nested fields, as in `{ me { item { reviews { id } ... on Book { reviews { author { name } } } } } }`.
The request for `name` was sent before the one that returns the authors. The same could happen when
two requests to one subgraph waited for each other through a third one, and when Stitching expected a
parent request to return keys that it never asks for. A field with `@requires` could get a wrong
value for the same reason.

Also keep every place a request is needed for when two requests for the same type are joined, and
find the fields of `@provides` when the field that provides them is selected twice.

Many queries now send fewer requests to subgraphs. Stitching leaves out a request when another one
already returns its fields, and joins requests to the same subgraph that can wait for each other.
