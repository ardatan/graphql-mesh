---
'@graphql-tools/stitch': patch
---

Send fewer requests to subgraphs for small queries. Entity fetches that go to the same subgraph but
wait for different fetches now share one request. Before, that only happened in large plans.

In this query, `warehouse` and `stock` both come from the `stock` subgraph, but `warehouse` first
needs `employer.id` from the `accounts` subgraph. Stitching used to send two requests to `stock`, and now
sends one:

```graphql
{
  me {
    employer {
      warehouse
    }
    reviews {
      book {
        stock
      }
    }
  }
}
```

Fetches stay separate when sharing a request would make another fetch start later, or when only one
of them depends on a condition such as `@include(if: $a)`.
