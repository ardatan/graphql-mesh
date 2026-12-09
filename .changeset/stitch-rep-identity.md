---
'@graphql-tools/stitch': patch
---

Use a shared cheap representation identity for entity batch dedupe and reuse hashes. Representations with `__typename` plus a single string or number key skip `JSON.stringify`; existing `cacheKeyFn` values stay in place.
