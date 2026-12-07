---
'@graphql-mesh/transport-connect': minor
'@omnigraph/json-schema': minor
'@omnigraph/openapi': minor
'@omnigraph/odata': minor
---

Connect `http.queryParams` evaluates as an object mapping: bare `$args`, named fields such as `id: $args.ids` and `limit: $(10)`, null omit, repeated array params, and append-only merge of source then connect queryParams (duplicate keys are kept).

Runtime serialization is scalars and repeated arrays only. Nested object flattening (`deepObject` / `allowDots`), global `jsonStringify`, OData `@alias` auto-JSON, qs `charset` / `indices` / `arrayFormat` for queryParams are no longer applied in the transport. OpenAPI / JSON Schema / OData loaders bake those shapes into the selection instead (`"filter[gt]": $args.filter.gt`, `"ids[]": $args.ids`, `->joinNotNull(",")`, `->jsonStringify()`).

Loaders also omit loader `queryParams` option keys that an operation already maps to `$args` from `@source`, and set GraphQL argument defaults for those static overlaps so omitted args still send the default without duplicate query keys. Operations that do not map a static key still get a `$()` literal on their `@connect` queryParams when another operation caused the key to leave `@source`.

### Migration

0.x: this is a breaking behavior change on a minor.

1. Regenerate / recompose subgraphs from OpenAPI / JSON Schema / OData so queryParams selections carry expanded keys and methods. **Old supergraphs that still emit unexpanded object values such as `filter: $args.filter` (or object items inside arrays) now fail the request** with an error naming the queryParams key/path (`http.queryParams value at "filter" evaluated to an object`). They are not silently dropped. After recompose, loaders emit expanded leaves (`"filter[gt]": $args.filter.gt`) or `->jsonStringify()` for object / array-of-object values that should be JSON. **Regeneration alone is not enough for `type: array` parameters whose items are objects:** without loader `queryStringOptions.jsonStringify` (or an explicit `->jsonStringify()` / hand-written leaf mapping), the selection may still be `ids: $args.ids` and the transport rejects the first object item. Enable JSON serialization for that parameter, or map leaf fields explicitly, before deploy. Hand-written SDL that relied on runtime deepObject flatten, `@alias` JSON, or `queryStringOptions` for queryParams must be updated the same way before deploy.

2. Update Connect `queryParams` selections that relied on field-level keys replacing earlier source keys. Matching keys from source and connect now both appear in the URL. Prefer:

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

Loader deepObject with known properties:

```graphql
http: {
  GET: "/products"
  queryParams: """
    "filter[gt]": $args.filter.gt
    "filter[lt]": $args.filter.lt
  """
}
```

OData parameter aliases:

```graphql
queryParams: """
  "@colors": $args.colors->jsonStringify()
"""
```

When a loader option and an operation both set the same query key (for example static `limit` plus `$args.limit`), only the `$args` mapping is stamped on `@source` / `@connect`; use the GraphQL argument (or its default) for that value.

Open deepObject parameters without known schema properties cannot be expanded at generation time; define properties (or use `->jsonStringify()` when a JSON value is intended). `queryStringOptions.indices` no longer produces `foo[0]=` query keys — arrays repeat (`foo=a&foo=b`) unless brackets/comma are baked into the selection.
