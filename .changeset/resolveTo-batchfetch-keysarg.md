---
'@graphql-tools/stitch': patch
---

`@resolveTo` batch joins (`keysArg` + `keyField`, optional `valueKeyField`) are planned as first-class `BatchFetch` hops with `resolveToBatch` instead of Island + additionalResolvers. Execute packs parent keys into one subgraph root-field call via `delegateToSchema` and writes results back (index-aligned or by `valueKeyField`).

**Migration:** none for `@resolveTo` configs. Batch joins that previously used the Island / additionalResolvers bridge now use `BatchFetch` + `resolveToBatch` with the same key packing semantics.
