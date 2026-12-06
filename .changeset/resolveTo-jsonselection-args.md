---
'@graphql-tools/stitch': minor
'@graphql-mesh/fusion-composition': minor
'@graphql-mesh/fusion-runtime': patch
---

`@resolveTo` on the stitch backbone accepts Connectors-style JSONSelection on the existing `sourceArgs` and `additionalArgs` scalars: a string value is evaluated with `applySelection` from `@graphql-mesh/json-selection`; an object value keeps the classic nested `{root.*}` map. String `additionalArgs` on non-batch Fetch hops are not carried into the fetch node yet; use an object map or a batch hop.

Batch hops use `$batch` inside a string `sourceArgs` selection (parent objects are passed as `$batch` at execute time). `valueKeyField` and the separate `resultSelection` arg are unchanged. Classic `keyField`, `keysArg`, `additionalArgs`, `result`, and `resultType` continue to work.

JSONSelection evaluation uses the shared `@graphql-mesh/json-selection` package (same core as Connectors).