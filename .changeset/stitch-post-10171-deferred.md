---
'@graphql-tools/stitch': patch
---

### Motivation

- Close deferred correctness and plan-time perf follow-ups from the QueryPlan document precompute work
- Keep sticky execute off the change set (no lean-runner / reuse-identity / elide rewrites)

### What

- Share compiled hydrate fragment bodies across spread wrappers
- Stamp client-variable sources on delegated binds; do not fall back to unrelated same-named wire
- Keep union reentry merge keys under member inline fragments
- Reject invalid subscription / mutation variables before subscribe or root writes
- Match classic flatten null-slot fidelity; coerce GraphQL 17 `default.value` like explicit inputs
