---
'@omnigraph/json-schema': minor
'@omnigraph/openapi': minor
'@omnigraph/raml': minor
'@graphql-mesh/transport-connect': minor
'@graphql-mesh/fusion-composition': minor
'@graphql-mesh/utils': minor
---

Breaking (0.x): REST / OpenAPI / JSON Schema / RAML subgraphs use Federation Connectors `connect/v0.4` (`@source` / `@connect`) on `@graphql-mesh/transport-connect` (`kind: "connect"`).

Final cutover (no intermediate `transport-rest` / `kind: "rest"` / `@httpOperation` step):

| Before | After |
| --- | --- |
| `@graphql-mesh/transport-rest` | `@graphql-mesh/transport-connect` |
| `@transport(kind: "rest")` | `@transport(kind: "connect")` |
| Mesh `@httpOperation` / Mesh `@transport` HTTP ops | `@source` / `@connect` (connect/v0.4) |
| `RESTTransportOptions` / `RESTTransportDirectiveOptions` | `ConnectTransportOptions` / `ConnectTransportDirectiveOptions` |

`transport-connect` executes `@connect` for Hive Gateway (path/queryParams/selection, form-urlencoded bodies, Mesh interpolators including `|base64`, Hive qs options). Mesh composition skips Mesh `@transport` and stitching `@source` for Connectors subgraphs. Hive Gateway loads transports as `@graphql-mesh/transport-${kind}`. Apollo Router ignores Mesh `@transport` and only runs `@connect` / `@source`.

### Before

```ts
import rest from '@graphql-mesh/transport-rest';

defineGatewayConfig({
  transports: { rest },
});
```

```graphql
schema @transport(subgraph: "API", kind: "rest", location: "https://api.example.com") {
  query: Query
}
```

### After

```ts
import connect from '@graphql-mesh/transport-connect';

defineGatewayConfig({
  transports: { connect },
});
```

```graphql
schema @transport(subgraph: "API", kind: "connect", location: "https://api.example.com") {
  query: Query
}
```

Recompose REST loaders so printed SDL emits `@source` / `@connect` instead of `@httpOperation`.
