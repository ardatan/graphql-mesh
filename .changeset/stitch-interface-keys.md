---
'@graphql-tools/stitch': patch
---

Fix interface fields that only another subgraph has. `{ me { item { title } } }` returned
`title: null` without an error when the subgraph that returns `item` does not have `title`, unless
the client also selected the key. The key was also missing when the client selected it under an alias
on a root field, as in `{ items { key: id title } }`, or behind `@skip` or `@include`.
