---
'@graphql-tools/federation': patch
---

Remove the subgraph `transformRequest` safety net that threw
`CRITICAL_ERROR` for unresolvable interface fields (`Was not able to find any
options for ...`). The stitch planner already rejects those selections as an
incomplete Island (`unresolvable interface field`), including the
`corrupted-supergraph-node-id` audit case, so the per-subgraph visit was
redundant work on every delegated request.
