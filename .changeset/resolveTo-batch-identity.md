---
'@graphql-tools/stitch': patch
---

`@resolveTo` batch hops whose JSONSelection `sourceArgs` read more than one `$batch` field keep parents distinct when they share the join key but differ in another mapped field (for example `ids: $batch.authorId` with `locales: $batch.locale`). Unique join keys still match by `valueKeyField` (including under response reordering). Duplicate join keys consume successive same-key rows in response order so a single-field `valueKeyField` cannot re-collapse them.
