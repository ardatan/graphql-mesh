---
'@graphql-tools/stitch': patch
---

Load the fields of types that a subgraph merges with different root fields

`getBackboneExecutorBySchema` left these fields `null`, without a request to the subgraph and without an error. For example, a subgraph merges `User` with `usersByIds` and `Product` with `productsByIds`:

```graphql
{
  user {
    score
  }
  product {
    rank
  }
}
```

`score` and `rank` were both `null`. Now Mesh sends one request with both root fields:

```graphql
query ($_v0_ids: [ID!]!, $_v1_ids: [ID!]!) {
  _v0_usersByIds: usersByIds(ids: $_v0_ids) {
    score
  }
  _v1_productsByIds: productsByIds(ids: $_v1_ids) {
    rank
  }
}
```

If one of the root fields is non-null, such as `[User]!`, Mesh sends one request per type. Otherwise a failure of one type would also remove the data of the other.

Two more cases no longer end in `null` without a reason:

- If a subgraph leaves out a key such as `id`, the response now has a `SATISFIABILITY_ERROR` for each field that needs it.
- If a subgraph leaves out `__typename` for a field with an object type, Mesh now still loads the other fields of that object.
