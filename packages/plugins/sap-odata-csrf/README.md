<p align="center">
  <a href="https://graphql-mesh.dev">
    <img src="https://raw.githubusercontent.com/ardatan/graphql-mesh/ardatan/mesh-v2-docs-scaffold-37e4/website/public/logo.svg" height="80" alt="GraphQL Mesh" />
  </a>
</p>

# `@graphql-mesh/plugin-sap-odata-csrf`

[![npm version](https://img.shields.io/npm/v/@graphql-mesh/plugin-sap-odata-csrf.svg)](https://www.npmjs.com/package/@graphql-mesh/plugin-sap-odata-csrf)
[![license](https://img.shields.io/npm/l/@graphql-mesh/plugin-sap-odata-csrf.svg)](https://github.com/ardatan/graphql-mesh/blob/master/LICENSE)

Hive Gateway / Mesh `onFetch` plugin that performs the SAP Gateway `X-CSRF-Token` handshake before
mutating OData calls (`POST`, `PUT`, `PATCH`, `DELETE`, and `POST /$batch`).

CSRF stays **out** of `@omnigraph/odata` and `transport-connect`.

## Installation

```bash
npm i @graphql-mesh/plugin-sap-odata-csrf
```

## Usage

```ts
import { defineConfig } from '@graphql-hive/gateway'
import { useSapODataCsrf } from '@graphql-mesh/plugin-sap-odata-csrf'

export const gatewayConfig = defineConfig({
  plugins: () => [
    // `endpoint` optional — defaults to stripping `/$batch` from the request URL
    useSapODataCsrf()
  ]
})
```

Pair with parentheses keys + multipart batch on compose:

```ts
loadODataSubgraph('ProductService', {
  endpoint: 'https://host/sap/opu/odata4/sap/api_product/srvd_a2x/sap/api_product/0001/',
  entityKeyFormat: 'parentheses',
  batch: 'multipart'
})
```

## E2E

See [`e2e/odata-sap-products`](../../../e2e/odata-sap-products) (mock-sap). Docs:
[S/4HANA-like OData product service](/v2/examples/sap-s4-odata).
