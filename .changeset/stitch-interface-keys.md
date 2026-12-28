---
'@graphql-tools/stitch': patch
---

Fix interface fields that only another subgraph has. `{ me { item { title } } }` returned
`title: null` without an error when the subgraph that returns `item` does not have `title`, unless
the client also selected the key. The key was also missing when the client selected it under an alias
on a root field, as in `{ items { key: id title } }`, or behind `@skip` or `@include`.

When several selected fields need different parts of the same object through `@requires`, such as
`maker { name }` and `maker { code }`, Stitching now asks for all parts together. Before, it sent one
more request to the same subgraph.

Requests no longer repeat `@include` or `@skip` in one place, which is not valid GraphQL. It happened
for a field with a condition inside a fragment with the same kind of condition, as in
`{ me { id ... @include(if: $a) { name @include(if: $b) } } }`.

When fields need the same field with different arguments, such as `price(currency: 1)` and
`price(currency: 2)`, Stitching fetches each variant under its own alias and gives each merge
callback the variant its field needs.
