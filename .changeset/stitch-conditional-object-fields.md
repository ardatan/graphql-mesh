---
'@graphql-tools/stitch': patch
---

Return a field that is selected more than once when only some of the selections have `@include` or `@skip`

For example, `{ product { warehouse { city } ... { warehouse @include(if: $details) { code } } } }` lost `warehouse.city` when `$details` was `false`. Stitching put the condition of the second selection on the first one too, so the subgraph did not return `warehouse` at all. Now every selection keeps only its own conditions.

Fields without a selection set, such as `name ... @include(if: $details) { name }`, had the same problem and are fixed too.
