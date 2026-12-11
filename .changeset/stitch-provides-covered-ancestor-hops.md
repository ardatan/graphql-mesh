---
"@graphql-tools/stitch": patch
---

Planning-large hop quality now stays at or below the Hive Router Rust query planner:

- Cross-wave same-subgraph densify folds BatchFetch and Fetch hops (Pass 3)
- Federation `@provides` external leaves (e.g. Review.author.displayName) stay on the providing hop
- Nested leaves already returned by the uniquely owning subgraph are not re-fetched
