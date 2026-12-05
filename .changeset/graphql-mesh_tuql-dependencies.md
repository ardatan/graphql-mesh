---
"@graphql-mesh/tuql": patch
---

The handler builds the schema with `tuql` directly and no longer depends on `@omnigraph/sqlite`. Dependency updates:

- Removed `@omnigraph/sqlite`
- Added `@graphql-mesh/cross-helpers` at `^0.4.18`
- Added `tuql` at `^1.7.0` as an optional dependency, as `@omnigraph/sqlite` previously provided it
