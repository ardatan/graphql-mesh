---
'@graphql-mesh/transport-connect': minor
---

Connect `http.queryParams` evaluates as an object mapping: bare `$args`, named fields such as `id: $args.ids` and `limit: $(10)`, null omit, repeated array params, and append-only merge of source then connect queryParams (duplicate keys are kept).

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
