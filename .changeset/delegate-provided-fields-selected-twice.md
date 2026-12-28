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
