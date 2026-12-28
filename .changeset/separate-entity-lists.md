---
'@graphql-tools/stitch': patch
---

Fix `null` and wrong values when several entity fetches to one subgraph are sent as one request

Entities that were loaded with different `@requires` inputs shared one entity list. A field with
`@requires` then also ran for entities that had no value for its input. If that field was non-null,
the whole entity became `null`:

```graphql
{
  book {
    related {
      strict # String! @requires(fields: "isbn")
    }
    sequel {
      stock # was null
    }
  }
}
```

The same happened with a response name that stands for different fields or arguments, such as
`related { x: stock }` next to `sequel { x: sold }`. One value could replace the other.

These fetches are still sent as one request, but each group now has its own entity list:

```graphql
query ($representations_0: [_Any!]!, $representations_1: [_Any!]!) {
  _e0: _entities(representations: $representations_0) {
    ... on Book {
      strict
    }
  }
  _e1: _entities(representations: $representations_1) {
    ... on Book {
      stock
    }
  }
}
```

Any non-null field now gets its own list when another part of the query did not ask for it. If
`strict` fails in `{ me { score } again: me { strict } }`, `me.score` keeps its value and only `again`
becomes `null`. This also covers non-null fields inside nested objects and fields with `@fromContext`
arguments. A field that another part asks for under a different `@include` or `@skip` condition also
gets its own list, and nested entity fetches keep the `@include` and `@skip` conditions of their
fields.

Types with different custom merge fields, such as `usersByIds` and `productsByIds`, can now share one
request as separate lists.

A field that another field needs as its `@requires` input or key is fetched even when the client
selects it under a different condition. In
`product { weight @include(if: $a) shipping @include(if: $b) }` with
`shipping @requires(fields: "weight")` and a `weight` that comes from another subgraph, `shipping`
gets its `weight`, and the response still follows `$a` for `weight`.

Entities still share one list when that is safe, so other requests do not change.
