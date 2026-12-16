---
'@graphql-tools/stitch': patch
'@graphql-tools/delegate': patch
'@graphql-tools/federation': patch
'@graphql-tools/wrap': patch
'@graphql-mesh/fusion-composition': minor
'@graphql-mesh/fusion-runtime': patch
'@graphql-mesh/json-selection': minor
---

### Motivation

- Cut per-request AST walks for hop docs, projection, and variable bags
- Keep sticky federation execute on a lean plan-stamped path

### What

- Plan-time execute facts (context docs, leaves, reuse, merge/hydrate, delegated docs, root fields)
- Lazy variable coerce / wire passthrough; reuse `info.variableValues` when present
- Lean wire + plan-stamped `reuseFrom` + lean syncTopo schedule (prefetch-aware)
- Smaller hop docs via same-type flatten and tighter `__typename`
- Internal plan rename to `QueryPlan` (not a public breaking change)
