# SAP S/4HANA OData CSRF (`onFetch` plugin)

SAP Gateway requires an `X-CSRF-Token` on mutating OData calls (`POST`, `PUT`, `PATCH`, `DELETE`,
and `POST /$batch`). Fetch the token with `X-CSRF-Token: Fetch` on a GET to the service root, then
send the returned token (and session cookies) on writes.

This handshake belongs in **Hive Gateway** as an `onFetch` plugin. Mesh's OData loader does not bake
CSRF into `@omnigraph/odata` or `transport-connect`.

## Usage

```ts
import { defineConfig } from '@graphql-hive/gateway'
import { useSapODataCsrf } from './useSapODataCsrf.js'

export const gatewayConfig = defineConfig({
  plugins: () => [
    // `endpoint` optional — defaults to stripping `/$batch` from the request URL
    useSapODataCsrf({
      endpoint: 'https://host/sap/opu/odata4/sap/api_product/srvd_a2x/sap/api_product/0001'
    })
  ]
})
```

Pair with Mesh compose options for S/4HANA-style product services:

```ts
loadODataSubgraph('ProductService', {
  endpoint: 'https://host/sap/opu/odata4/sap/api_product/srvd_a2x/sap/api_product/0001/',
  entityKeyFormat: 'parentheses',
  batch: 'multipart'
})
```

## Local mock

[`mock-sap`](https://pypi.org/project/mock-sap/) (`mock-sap==0.23.0`) speaks S/4HANA-like OData V4
product URLs, multipart `$batch`, and CSRF. See `e2e/odata-sap-products` for the Mesh e2e that uses
it.
