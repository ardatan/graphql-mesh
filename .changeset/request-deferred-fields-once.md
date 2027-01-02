---
'@graphql-tools/delegate': patch
---

Request each field under `@defer` once

With type merging through `merge`, deferred fields that need more than one request were requested again and again. For example, `{ part { id ... @defer { maker { title } name } } }`, where `maker` and `title` come from different subgraphs, failed with "Maximum call stack size exceeded" or never finished. Smaller queries finished, but sent some requests twice. All of them now return the same data as without `@defer`, and each field is requested once.

When a deferred field of a merged entity failed, the field name was in the error path twice, for example `["part", "brokenMaker", "brokenMaker"]`. The error is now reported once, at `["part", "brokenMaker"]`.
