---
'@graphql-tools/stitch': patch
'@graphql-tools/delegate': patch
'@graphql-tools/federation': patch
'@graphql-tools/wrap': patch
---

### Motivation

- Cut per-request AST walks for hop docs, projection, and variable bags
- Keep sticky federation execute on a lean plan-stamped path
- Close deferred plan-time and coerce follow-ups without touching sticky lean runners

### What

- Plan-time execute facts (context docs, leaves, reuse, merge/hydrate, delegated docs, root fields)
- Lazy variable coerce / wire passthrough; reuse `info.variableValues` when present
- Lean wire + plan-stamped `reuseFrom` + lean syncTopo schedule (prefetch-aware)
- Smaller hop docs via same-type flatten and tighter `__typename`
- Internal plan rename to `QueryPlan` (not a public breaking change)
- Share compiled hydrate fragment bodies across spread wrappers
- Stamp client-variable sources on delegated binds (no unrelated same-named wire fallback)
- Keep union reentry merge keys under member inline fragments
- Reject invalid subscription / mutation variables before subscribe or root writes
- Match classic flatten null-slot fidelity; coerce GraphQL 17 `default.value` like explicit inputs
