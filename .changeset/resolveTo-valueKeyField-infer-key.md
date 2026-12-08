---
'@graphql-tools/stitch': minor
---

`@resolveTo` batch hops: when `valueKeyField` is omitted, plan it from an unambiguous single-field `@key` on the subgraph result type if the batch join means that field (`$batch.<field>` leaf name matches, or the batched argument is linked with `@is` / `@lookup`). Explicit `valueKeyField` always wins. Otherwise rematch stays positional (no error).

**Migration**

Before (join and `@key` are both `id`; rematch field written by hand):

```graphql
author: Author
  @resolveTo(
    subgraph: "Authors"
    coordinate: "Query.authors"
    args: "ids: $batch.id"
    valueKeyField: "id"
  )
```

After (same rematch; omit `valueKeyField`):

```graphql
author: Author
  @resolveTo(
    subgraph: "Authors"
    coordinate: "Query.authors"
    args: "ids: $batch.id"
  )
```

If you batch by `sku` against a type with `@key(fields: "id")` and rely on positional order, behavior is unchanged: Mesh does not infer `valueKeyField`. Set it only when you want keyed rematch on a chosen result field.
