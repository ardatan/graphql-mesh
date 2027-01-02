---
'@graphql-tools/batch-delegate': patch
'@graphql-tools/delegate': patch
---

Keep deferred alias checks and batched error paths on the selected field

Two deferred fragments could fail when a deferred patch had no nested patches. A repeated field name could also let an outer selection use the inner object type. A batched deferred error could drop a descendant from its path. A streamed item error no longer follows `__proto__`. When a batched load has no context, its loader stays with that operation instead of remaining on the schema.

An aliased field under a deep interface no longer repeats the same ancestor walk for every type sequence. While a deferred patch is still open, a batched list stays a list and an array-valued scalar keeps its value. A missing-field wait records the original object if the resolver receives the incremental proxy.
