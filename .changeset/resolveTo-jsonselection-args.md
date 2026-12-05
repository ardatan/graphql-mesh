---
'@graphql-tools/stitch': minor
'@graphql-mesh/fusion-composition': minor
'@graphql-mesh/fusion-runtime': patch
'@graphql-mesh/transport-connect': patch
---

`@resolveTo` supports Connectors-style JSONSelection args on the stitch backbone: `sourceArgsSelection`, `additionalArgsSelection`, `resultSelection`, and documented `batch: { keys, arg, value }`.

Legacy `sourceArgs`, `additionalArgs`, `result`, `resultType`, `keyField`, `keysArg`, and `valueKeyField` continue to plan and execute on the same Fetch / BatchFetch hops. `filterBy` is unchanged.

JSONSelection evaluation reuses `applySelection` from `@graphql-mesh/transport-connect/selection`.