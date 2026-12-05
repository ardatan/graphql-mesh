---
'@graphql-tools/stitch': minor
'@graphql-mesh/fusion-composition': minor
'@graphql-mesh/fusion-runtime': patch
'@graphql-mesh/transport-connect': patch
---

`@resolveTo` on the stitch backbone accepts Connectors-style JSONSelection on the existing `sourceArgs` and `additionalArgs` scalars: a string value is evaluated with `applySelection` from `@graphql-mesh/transport-connect/selection`; an object value keeps the classic nested `{root.*}` map.

Batch hops use `$batch` inside a string `sourceArgs` selection (parent objects are passed as `$batch` at execute time). `valueKeyField` and the separate `resultSelection` arg are unchanged. Classic `keyField`, `keysArg`, `additionalArgs`, `result`, and `resultType` continue to work.

JSONSelection evaluation is shared with Connectors via the connect transport `selection` export.