---
'@graphql-tools/stitch': patch
---

Request `@provides` fields below fragments

When a selection was inside a fragment on another type, or inside a union, the gateway could leave a
field that the subgraph provides out of the request. The field then came back as `null`, or took one
more fetch to load.

For example, with `Review.author: User @provides(fields: "nick")`, `nick` was `null` here:

```graphql
{
  items {
    reviews {
      item {
        ... on Toy {
          reviews {
            author {
              nick
            }
          }
        }
      }
    }
  }
}
```

A field that is provided for only some types of an interface is now requested on those types, and not
on the interface. The same goes for fields below it: with
`@provides(fields: "... on Book { owner { nick } }")` on a field that returns an interface, `nick` is
requested only when the query asks for the `owner` of a `Book`. When the query asks for the `owner`
of every type of that interface, a `Toy` gets its `nick` from the subgraph that owns it. Before, it
was `null`.

When a subgraph returns a narrower interface than the supergraph, such as `[Item]` for a `[Node]`
field, the fields it provides are also used when the query selects them on the types of `Item`.
Fields inside several nested fragments of a `provides` selection are used only for the types that
all of those fragments include.

A fragment on an interface or union that the subgraph cannot use at that place, such as an interface
that only another subgraph has, is now planned on the object types that it covers. Provided fields
come from that subgraph, and the other fields are loaded from the subgraph that owns them.
