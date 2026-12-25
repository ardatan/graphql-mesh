---
'@graphql-tools/stitch': patch
---

Keep nested entity fields in the query plan, fetch aliased entity representations in separate `_entities` selections when a combined selection is invalid, reuse same-path coalesce dependency checks, and avoid extra subgraph waits and root fetches so planning-large and 4-subgraph plans stay within the query planner's step and fetch counts.
