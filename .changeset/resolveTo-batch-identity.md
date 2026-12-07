---
'@graphql-tools/stitch': patch
---

`@resolveTo` batch hops whose JSONSelection `sourceArgs` read more than one `$batch` field keep parents distinct when they share a join key but differ in another mapped field (for example `ids: $batch.authorId` with `locales: $batch.locale`, or `inputs: $batch { authorId locale }`). Unique join keys match by `valueKeyField` (including when the remote reorders rows). Duplicate join keys consume successive same-key rows in response order, keep keyed null slots aligned, assign one same-key list row per composite parent, and error when too few same-key rows arrive.

Migration: multi-field `$batch` sourceArgs (dotted or brace form) keep parents distinct when join keys collide but another mapped field differs. Do not rely on colliding join keys collapsing to a single parent. Single-field `$batch` and classic `keyField` / `keysArg` hops are unaffected. Remotes that return too few rows for a duplicated join key surface a GraphQL error instead of silently shifting later parents.
