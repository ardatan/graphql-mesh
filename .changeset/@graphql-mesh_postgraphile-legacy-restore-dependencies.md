---
"@graphql-mesh/postgraphile": patch
---

The handler keeps using `postgraphile` and `postgraphile-core` to build and execute the schema. Dependency updates:

- Updated `@graphql-hive/logger` to `^2.0.0` (from `^1.1.1`)
- Updated `@graphql-hive/pubsub` to `^3.0.0` (from `^2.2.1`)
- Updated `@graphql-tools/delegate` to `^13.0.0` (from `^12.3.3`)
