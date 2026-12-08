---
'@graphql-tools/stitch': minor
---

`@resolveTo` batch hops: when `valueKeyField` is omitted, plan it from an unambiguous single-field `@key` on the subgraph result type if the batch join key means that field (`keyField` / `$batch.<field>` leaf name matches, or the keys argument is linked with `@is` / `@lookup`). Explicit `valueKeyField` always wins. Otherwise rematch stays positional (no error).

**Migration**

Before (join key and `@key` are both `id`):

```graphql
author: Author
  @resolveTo(
    sourceName: "Authors"
    sourceTypeName: "Query"
    sourceFieldName: "authors"
    keyField: "id"
    keysArg: "ids"
    valueKeyField: "id"
  )
```

After (same rematch; `valueKeyField` optional):

```graphql
author: Author
  @resolveTo(
    sourceName: "Authors"
    sourceTypeName: "Query"
    sourceFieldName: "authors"
    keyField: "id"
    keysArg: "ids"
  )
```

If you batch by `sku` against a type with `@key(fields: "id")` and rely on positional order, behavior is unchanged: Mesh does not infer `valueKeyField`. Set it only when you want keyed rematch on a chosen result field.
