---
'@graphql-mesh/transport-connect': minor
'@omnigraph/json-schema': patch
'@omnigraph/openapi': patch
---

Connect `http.queryParams` evaluates as an object mapping: bare `$args`, named fields such as `id: $args.ids` and `limit: $(10)`, null omit, repeated array params, and append-only merge of source then connect queryParams (duplicate keys are kept).

OpenAPI / JSON Schema loaders omit loader `queryParams` option keys that an operation already maps to `$args` from `@source`, and set GraphQL argument defaults for those static overlaps so omitted args still send the default without duplicate query keys.

### Migration

Update Connect `queryParams` selections that relied on field-level keys replacing earlier source keys. Matching keys from source and connect now both appear in the URL. Prefer:

```graphql
@connect(
  source: "api"
  http: {
    GET: "/products"
    queryParams: """
      id: $args.ids
      limit: $(10)
    """
  }
  selection: "name"
)
```

Bare `$args` spreads GraphQL arguments (nulls omitted):

```graphql
http: { GET: "/products", queryParams: "$args" }
```

When a loader option and an operation both set the same query key (for example static `limit` plus `$args.limit`), only the `$args` mapping is stamped on `@source` / `@connect`; use the GraphQL argument (or its default) for that value.
