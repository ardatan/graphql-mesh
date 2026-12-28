---
'@graphql-tools/stitch': patch
---

Fetch every field of a nested selection when Mesh plans that selection in more than one step.

Fields under a type condition could come back as `null` when the same nested field was already partly planned. Here `title` and `stock` come from different subgraphs, and the inner `stock` was `null`:

```graphql
{
  items {
    ... on Book {
      reviews {
        item {
          title
          ... on Toy {
            reviews {
              item {
                title
                ... on Book {
                  stock
                }
              }
            }
          }
        }
      }
    }
  }
}
```

Entity fetches that are merged also keep all of their paths. A path could be lost when the merged fetches listed the same path twice.
