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

A requirement also gets its own alias when another concrete type selects a different field under
the same response name. `{ me { item { ... on Book { needed: id } title } } }` failed validation
when `title` needs `needed: rank`, because GraphQL requires those response shapes to agree. Each
merge callback reads the alias of the path that fetched its requirement, so two paths can isolate
the same requirement under different aliases. The same holds below fragments on an ancestor, as in
`{ items { ... on Book { author { price(currency: 3) title } } } }`, where each ancestor type can
use its own alias. A client alias of the same variant does not hide that requirement from the
callback, and neither does a selection of that variant behind `@skip` or `@include`.
