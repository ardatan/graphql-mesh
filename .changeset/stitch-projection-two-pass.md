---
'@graphql-tools/stitch': patch
---

On the happy path, response projection skips building response paths. When a non-null field is missing (or another projection error needs a location), projection runs a second pass with paths so error `path` values are correct, without pushing the same error twice. Projected objects remain `Object.create(null)`.
