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

A non-null field with `@requires` also gets its own list when another entity needs the same input but
did not ask for that field, or asks for it under a different `@include` or `@skip` condition. The
input can be `null`, and a field that fails on it would turn the whole entity into `null`. Nested
entity fetches keep the `@include` and `@skip` conditions of their fields.

A field that another field needs as its `@requires` input or key is fetched when the client asks
for it or when that other field needs it. In
`product { weight @include(if: $a) shipping @include(if: $b) }` with
`shipping @requires(fields: "weight")` and a `weight` that comes from another subgraph, `weight` is
fetched when `$a` or `$b` holds, and the response still follows `$a` for `weight`.

When the client selects one object under several conditions, as in
`author @include(if: $a) { id } author @include(if: $b) { id name }`, a field below only one of them
keeps that condition. A field that is fetched after its `@requires` inputs and has several
conditions runs only when one of them holds.

Entities still share one list when that is safe, so other requests do not change.
