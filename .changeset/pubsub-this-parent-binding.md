---
'@graphql-mesh/json-selection': patch
'@graphql-mesh/subgraph': patch
'@graphql-mesh/utils': patch
'@graphql-mesh/fusion-runtime': patch
'@graphql-tools/stitch': patch
---

Bugfix: `@pubsubPublish` / `@pubsubOperation` JSONSelection `$this` binds to the GraphQL parent (same as `@connect` and the pubsub spec), not the bus payload or field result. The selection root (`$` / bare paths) remains the payload or field result.

If a `selection` relied on the previous incorrect `$this.foo` meaning a payload key, use `$.foo` for a standalone value projection (same idea as legacy `result: "foo"`). Bare `foo` is an object-map field (Connect top-level form, e.g. `id title: name`), not a value projection. Keep `$this` paths only for the GraphQL parent. `$args` is unchanged.
