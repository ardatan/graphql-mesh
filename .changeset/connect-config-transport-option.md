---
'@graphql-mesh/transport-connect': minor
'@graphql-mesh/utils': minor
---

Connect `$config` is read from `ConnectTransportOptions.config` (`transportEntry.options.config` / `@transport(kind: "connect", options: { config: { ... } })`) and forwarded into path, header, queryParams, body, and selection evaluation.

### Migration

Set `$config` on the Connect subgraph transport entry instead of leaving it empty:

```graphql
schema
  @transport(
    kind: "connect"
    subgraph: "api"
    options: { config: { tenant: "acme", apiKey: "secret" } }
  ) {
  query: Query
}
```

```ts
// Gateway transportEntries (same shape as transportEntry.options)
transportEntries: {
  api: {
    options: {
      config: { tenant: 'acme', apiKey: 'secret' },
    },
  },
}
```

Use `$config` / `{$config...}` in Connect HTTP mappings:

```graphql
@connect(
  source: "api"
  http: {
    GET: "/{$config.tenant}/items"
    headers: [{ name: "x-api-key", value: "{$config.apiKey}" }]
    queryParams: "tenant: $config.tenant"
  }
  selection: "name"
)
```
