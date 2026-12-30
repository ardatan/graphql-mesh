---
'@graphql-tools/stitch': patch
'@graphql-tools/delegate': patch
---

Fetch every field of an entity that appears again below another entity. For
`topProducts { reviews { author { name reviews { product { reviews { id } } } } } }`, the innermost
`product.reviews` came back as `null` without an error. The planner cut the inner product down to its
key, and planned no other fetch for the fields it had cut.

The same `null` also appeared when the inner entity selected an interface field from another subgraph
next to a nested entity, for example `item { title reviews { author { name } } }`. The planner first
planned only `title`, and then treated the whole `item` as planned.

Three related cases are fixed too:

- A fetch was lost when an entity selects the same field as another entity of its type below it, for
  example `author { score friend { score } }`. The planner counted fields the subgraph does not have
  as returned.
- A field covered by `@provides` below a value type, such as
  `box: Box @provides(fields: "owner { nick }")`, is no longer fetched again from another subgraph.
  When `Box.owner` has its own `@provides`, both are used.
- Fields came back as `null` when all fields of an entity were in inline fragments, for example
  `author { ... on User { name } ... on User { text } }`. The request did not ask for `__typename`,
  so the next fetch was skipped.

Entities with several keys that are fetched from one field, as Federation does with `_entities`, no
longer get the data of another entity when some of them have only one of the keys. All of them shared
one batch, which told them apart by the first key alone. When each key has its own
`cacheKeyFn`, that function is now used for its own keys, so keys such as a `Map` stay apart too.

When one entity appears in several places of a query, each place now keeps its own fields below it.
For `{ first { book { stock(n: 1) } } all { book { stock } } }`, where `first` and `all` return the
same shop, both places returned the same `stock`. They shared one `book` object, so the value fetched
for one place replaced the value of the other. Each place now gets its own copy when other fields are
fetched below them.

Fields inside a named fragment on a nested entity are left out when the subgraph does not return
them. A chain of fragments that spreads the next fragment twice stays shared, so planning and the
subgraph request stay linear. Conflicting fields inside such fragments are still aliased in a batch,
and a composite key that is partly selected inside a fragment gets the rest of its fields. When a
client alias takes the name of one of those key fields, such as `warehouse { code country: code }`,
the whole key is fetched under a separate alias and the client alias keeps its value.

When entry points share a batch and a `cacheKeyFn` returns a symbol, an object or a function, two
different results stay different even if they print the same way. Copying a reused field named
`__proto__` keeps it as an own property of that result.
