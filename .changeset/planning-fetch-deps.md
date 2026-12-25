---
'@graphql-tools/stitch': patch
---

Keep nested entity fields in the query plan, alias conflicting fields inside one `_entities` selection when a combined BatchFetch selection is invalid, reuse same-path coalesce dependency checks, and avoid extra subgraph waits and root fetches so planning-large and 4-subgraph plans stay within the query planner's step and fetch counts. Merged root retries stay unbatched, and alias restore merges corresponding list items.
