---
"@graphql-mesh/fusion-composition": minor
"@graphql-mesh/json-selection": minor
"@graphql-mesh/runtime": patch
"@graphql-mesh/string-interpolation": patch
"@graphql-mesh/transport-connect": minor
"@graphql-mesh/utils": minor
"@graphql-tools/stitch": patch
"@omnigraph/json-schema": minor
"@omnigraph/odata": minor
"@omnigraph/openapi": minor
"@omnigraph/raml": minor
"json-machete": minor
---

REST, OpenAPI, JSON Schema, and RAML subgraphs cut over to Federation Connectors on transport-connect

### Why
Mesh REST-family subgraphs previously used a separate transport-rest stack (@httpOperation / kind: "rest"). Apollo Connectors connect/v0.4 is the shared HTTP mapping model for Hive Gateway and Apollo Router, so Mesh completes a direct cutover to @graphql-mesh/transport-connect (kind: "connect") without an intermediate rest transport step.

### What changed
- Loaders for JSON Schema, OpenAPI, and RAML emit @source / @connect (connect/v0.4) and run on transport-connect. @graphql-mesh/transport-rest and kind: "rest" / @httpOperation are removed.
- Connect $config is read from ConnectTransportOptions.config (transportEntry.options.config / @transport options.config) and forwarded into path, header, queryParams, body, and selection evaluation.
- http.queryParams evaluates as an object mapping: bare $args, named fields, null omit, repeated array params, and append-only merge of source then connect queryParams. Nested object flattening and related qs options are no longer applied in the transport; loaders bake those shapes into the selection instead.
- Type-level @connect entity refs support real list batching via $batch (path, queryParams, body, or header value), with optional batch.maxSize chunking. Mixing $batch with $this, field-level $batch, or keys absent from selection is rejected.
- Connect v0.4 targets Federation 2.14 (FEDERATION_LINK_URL). Mesh Compose rewrites Federation @link versions above Guild's highest supported version down to that version (up to v2.14) before composing.
- Connectors reprocess / multipart / entity-key edge cases: preserveExistingFieldResolvers skips already-wired @connect fields; multipart takes precedence for File args; empty unsupported-MIME bodies only after a successful 0-byte drain.
- Frozen resolver argument objects are copied before mutation so executors that pass non-extensible args no longer throw.
- json-machete exports joinUrlPreservingPathAmpersands so literal & characters in URL paths are kept; transport-connect and OData/JSON Schema loaders use it.

### Migration
```graphql
# Before
schema @transport(kind: "rest", ...)

# After
schema
  @transport(
    kind: "connect"
    options: { config: { apiKey: "{$env.API_KEY}" } }
  )
```

```graphql
# Entity batching
type Product
  @connect(
    http: { GET: "/products", queryParams: { ids: "$batch.id" } }
    selection: "id name"
    entity: true
  ) @key(fields: "id")
```

Replace imports of @graphql-mesh/transport-rest with @graphql-mesh/transport-connect. Subgraphs that need Apollo Router Connectors need Federation @link 2.14 and Router 2.15.0 or newer.
