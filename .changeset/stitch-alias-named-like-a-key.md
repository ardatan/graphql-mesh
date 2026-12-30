---
'@graphql-tools/stitch': patch
---

Fix wrong values when a client alias has the name of a field Stitching needs for itself

For `{ item { id: title } }`, where `id` is the key of `Item` and another subgraph has `title`, Stitching
returned the key instead of the title, without an error. In other queries the title was sent as the
key. The same happened with an alias named like a `@requires` input, a part of a composite or nested
key, or `__typename`.

Three related cases are fixed too:

- `{ part { depot { city } } }` returned `city: null` when `depot { code }` is part of the key of
  `Part` and the client did not select `code`.
- A field was missing when a fragment in the same selection repeated it behind a false `@include`.
- With the executor from `getBackboneExecutorBySchema`, items of a union or interface could contain
  the internal field `__stitch_typename`.
