---
'@graphql-tools/stitch': minor
'@graphql-mesh/compose-cli': minor
---

Handle previously unsupported `@resolveTo` argument shapes as first-class backbone hops or reject invalid shapes at compose time with clear diagnostics instead of failing operations with `INCOMPLETE_STITCH_PLAN`.

Planned as first-class `Fetch` / `BatchFetch` hops:

- Bracketed destination argument paths in `sourceArgs`, `additionalArgs`, and `keysArg` (such as `input.ids[0]`, `ids[0]`, `filters[0].id`, and `payload['a.b']`).
- Quoted-bracket `args` interpolation keys (such as `{args['x']}`, `{args["x"]}`, `{args['filter']['id']}`, and `{args.filter['id']}`).
- Number, boolean, null, and array leaf values in `sourceArgs` and `additionalArgs` (including arrays containing interpolated strings and nested objects, with parent field dependency inference).

Rejected at compose time in `validateSupergraphSdl` (and reported with specific diagnostics at plan time):

- Partial batch configurations: `keyField` without `keysArg`, `keysArg` without `keyField`, or `valueKeyField` without both `keyField` and `keysArg`.
- Interpolation roots outside `root`, `args`, `context`, `env`, and `info`.
- Malformed bracket argument paths or malformed `root[...]` / `args[...]` bracket expressions.

Migration:

No changes are needed for configs using bracketed argument paths, quoted-bracket `args['x']` keys, or array, number, boolean, or null argument leaves; those now plan and execute directly.

If a schema previously defined a partial batch `@resolveTo` or an unknown interpolation root, update the directive before composing:

Before:

```graphql
extend type Book {
  author: Author
    @resolveTo(
      sourceName: "Authors"
      sourceTypeName: "Query"
      sourceFieldName: "authors"
      keyField: "authorId"
    )
  reviewer: Reviewer
    @resolveTo(
      sourceName: "Reviewers"
      sourceTypeName: "Query"
      sourceFieldName: "reviewer"
      sourceArgs: { id: "{parent.reviewerId}" }
    )
}
```

After:

```graphql
extend type Book {
  author: Author
    @resolveTo(
      sourceName: "Authors"
      sourceTypeName: "Query"
      sourceFieldName: "authors"
      keyField: "authorId"
      keysArg: "ids"
    )
  reviewer: Reviewer
    @resolveTo(
      sourceName: "Reviewers"
      sourceTypeName: "Query"
      sourceFieldName: "reviewer"
      sourceArgs: { id: "{root.reviewerId}" }
    )
}
```
