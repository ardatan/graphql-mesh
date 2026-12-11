---
'@graphql-tools/stitch': patch
---

Use `Object.hasOwn` on the projection hot path (Hive Gateway router-runtime #2816 style) instead of `Object.prototype.hasOwnProperty.call`.
