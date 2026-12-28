---
'@graphql-tools/delegate': patch
---

Request `@provides` fields when their parent field is selected twice

When a query selected the same field twice, only the last selection was checked for fields that the
subgraph provides. With `Review.author: User @provides(fields: "nick")`, `nick` was `null` here:

```graphql
{
  toys {
    reviews {
      author {
        nick
      }
      author {
        score
      }
    }
  }
}
```

All selections of the field are now checked, and each keeps its own `@skip` and `@include`.

A field that an `override` routes to another subgraph is no longer requested when it is a provided
field, or when it is selected on a union.

`@defer` and `@stream` on a provided field are no longer sent to a subgraph that did not opt in with
`defer: true`. Such a subgraph rejected the whole request.

The provided fields that are added to a request also no longer contain fragments that can never
match, such as `... on Toy` inside `... on Book`, or fragments on a type that the subgraph does not
have. A subgraph that validates requests rejected the whole request because of them.
