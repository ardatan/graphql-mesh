---
'@graphql-tools/stitch': patch
---

Move stitch plan AST walks out of execute and projection. Execute reads plan stamps for context documents, alias templates, leaf keys, reuse, merge keys, hydrate programs, delegated documents, resolveTo coverage, and root field lists. The plan root stays the source. One flat program holds hops, schedule, topo order, and mode for both sync topo and dataflow. The entity reuse index stays separate. Runtime decisions stay limited to request values, skip and include results, concrete types, parent data, and context group count.
