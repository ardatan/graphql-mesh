---
'@graphql-tools/stitch': patch
---

Do not send a request that only loads fields excluded by `@skip` or `@include`.

Here `title` and `stock` come from different subgraphs. The subgraph with `stock` got a request even when `$withStock` was `false`, and Stitching then left the field out of the result:

```graphql
query ($withStock: Boolean!) {
  book {
    related {
      title
      stock @include(if: $withStock)
    }
  }
}
```

Stitching skips that request, along with any request that only loads keys for it. A request is still sent when it loads another field that is included, or a field that an included field needs, for example through `@requires`. Fetches that can share one request still share it when another fetch of that group is excluded, and an excluded fetch is never sent on its own. Results do not change.
