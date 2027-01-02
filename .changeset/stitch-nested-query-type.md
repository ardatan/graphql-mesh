---
'@graphql-tools/stitch': patch
---

Return the same data for a `Query` type below another field as for the root `Query`

A schema can return the `Query` type from another field, for example `type Payload { query: Query }`. In `{ payload { query { part { label } } } }`, fields of that `Query` could be `null` or hold the value of another field when an alias had the name of a key. Stitching now returns the same data for these fields as at the root, and their errors keep the full path.
