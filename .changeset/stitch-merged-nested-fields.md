---
'@graphql-tools/stitch': patch
---

Fetch fields of an inline fragment without a type condition when a nested field returns an interface or a union that has its own entry point.

A selection such as `... @include(if: $on) { extra }` under that nested field came back as `null`. Stitching now plans those fields, and keeps the `@include` or `@skip` on them.
