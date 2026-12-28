---
'@graphql-tools/stitch': patch
---

Fix a field that is selected again with other nested fields, as in
`{ me { item { reviews { id } ... on Book { reviews { author { name } } } } } }`. When another
subgraph resolves `name`, it was `null` without an error, because Mesh looked only at the first
`reviews` to decide which request must come first. A field with `@requires` could get a wrong value,
because its subgraph was asked before the required field had arrived.

Also keep every place a request is needed for when two requests for the same type are joined. If one
of them listed the same place more than once, the other one could lose places, and its fields came
back as `null` there.
