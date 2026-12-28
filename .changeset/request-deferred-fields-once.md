---
'@graphql-tools/delegate': patch
---

Request each field under `@defer` once

With type merging through `merge`, deferred fields that need more than one request were requested again and again. For example, `{ part { id ... @defer { maker { title } name } } }`, where `maker` and `title` come from different subgraphs, failed with "Maximum call stack size exceeded" or never finished. Smaller queries finished, but sent some requests twice. All of them now return the same data as without `@defer`, and each field is requested once.

Errors of these fields are now reported at the right path. The field name was in it twice, for example `["part", "maker", "maker"]`.
