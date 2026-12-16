# SAP S/4HANA-like OData V4 product service (Connectors)

Shows Mesh Compose + Hive Gateway against an S/4-style **API_PRODUCT** OData V4 service:

| Concern                                           | Where                                                             |
| ------------------------------------------------- | ----------------------------------------------------------------- |
| Parentheses entity keys (`Product('MZ-FG-C100')`) | `entityKeyFormat: 'parentheses'` in `mesh.config.ts`              |
| Multipart `$batch` (CRLF, path-relative URLs)     | `batch: 'multipart'` in `mesh.config.ts`                          |
| CSRF for POST / `$batch`                          | `useSapODataCsrf` Gateway `onFetch` plugin in `gateway.config.ts` |

CSRF is **not** part of `@omnigraph/odata` / `transport-connect` — keep it in Gateway.

## Quick start (local mock)

No published Hub image for mock-sap; this example builds `python:3.12-slim` +
[`mock-sap==0.23.0`](https://pypi.org/project/mock-sap/).

```sh
# terminal 1 — mock OData V4 product API on :8000
yarn mock

# terminal 2 — compose + gateway (from repo root after yarn install)
yarn workspace @examples/odata-sap-s4-products start:dev
```

Then open the Gateway playground and run `example-query.graphql` (seeded ids `MZ-FG-C100` /
`MZ-RM-S200`).

### Point at a real system

```sh
export SAP_ODATA_PRODUCT_ENDPOINT='https://host/sap/opu/odata4/sap/api_product/srvd_a2x/sap/api_product/0001'
yarn workspace @examples/odata-sap-s4-products start:dev
```

## Config sketch

```ts
// mesh.config.ts
loadODataSubgraph('ProductService', {
  endpoint: 'https://…/sap/opu/odata4/sap/api_product/srvd_a2x/sap/api_product/0001/',
  entityKeyFormat: 'parentheses',
  batch: 'multipart'
})

// gateway.config.ts
defineConfig({
  plugins: () => [useSapODataCsrf()]
})
```

Automated coverage lives in `e2e/odata-sap-products` (same mock + options).
