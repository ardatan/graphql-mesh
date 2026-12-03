---
'@graphql-tools/stitch': patch
'@graphql-tools/federation': patch
---

Correctness follow-ups for Federation `@context` / `@fromContext` on the stitch backbone:

- Pathless contextual error expansion filters typed-fragment leaves by each parent's runtime type (mixed covering Book/Movie Fetches).
- Bridge injection is scoped to the provider occurrence that needs it (e.g. `buyer` vs sibling `reviewer` of the same `User` type).
- Context path walks combine repeated same-response-key selections (`wrapper { id }` + `wrapper { transactions }`).
- Late fold gives ordinary `BatchFetch` only its own completion IDs when Parallel with contextual hops.
- Progressive-override migration notes clarify that `overrideLabels` must be passed via `stitchSchemas` / `attachBackboneExecutor` even without contextual directives.
