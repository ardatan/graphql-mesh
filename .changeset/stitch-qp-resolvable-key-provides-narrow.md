---
'@graphql-tools/stitch': patch
'@graphql-mesh/federation': patch
---

Omit `@requires` edges without a resolvable `@key` (Hive Router #2019) and wrap narrowed `@join__field(type:)` `@provides` selections in typed inline fragments (Hive Router #2017).
