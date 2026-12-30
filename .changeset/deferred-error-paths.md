---
'@graphql-tools/delegate': patch
---

Report errors of deferred fields at the right path

When a field under `@defer` failed in the subgraph, the field name was in the error path twice, for example `["part", "price", "price"]` instead of `["part", "price"]`.
