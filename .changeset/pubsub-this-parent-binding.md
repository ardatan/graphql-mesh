---
'@graphql-mesh/json-selection': minor
'@graphql-mesh/subgraph': minor
'@graphql-mesh/utils': minor
'@graphql-mesh/fusion-runtime': major
'@graphql-tools/stitch': major
---

`@pubsubPublish` / `@pubsubOperation` JSONSelection `$this` now binds to the GraphQL parent (same as `@connect`), not the bus payload or field result. The selection root (`$` / bare paths) remains the payload or field result.

**Migration:** If a `selection` used `$this.foo` to mean a key on the published or subscribed payload, replace it with an unbraced field such as `foo` (Connect top-level form, e.g. `id title: name`) or `$.foo` as a single path. Keep `$this` paths only when reading the GraphQL parent of the annotated field. `$args` is unchanged.
