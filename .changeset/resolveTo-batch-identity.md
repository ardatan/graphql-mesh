---
'@graphql-tools/stitch': patch
---

`@resolveTo` batch hops whose JSONSelection `sourceArgs` read more than one `$batch` field keep parents distinct when they share the join key but differ in another mapped field (for example `ids: $batch.authorId` with `locales: $batch.locale`). Fan-out for those hops is index-aligned so a single-field `valueKeyField` cannot re-collapse them.
