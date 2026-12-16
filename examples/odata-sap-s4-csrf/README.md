# SAP S/4HANA OData CSRF (`onFetch` plugin)

The full runnable example (parentheses keys, multipart `$batch`, CSRF, local mock) lives in
**[`../odata-sap-s4-products`](../odata-sap-s4-products)**.

This folder re-exports `useSapODataCsrf` for short import paths:

```ts
import { defineConfig } from '@graphql-hive/gateway'
import { useSapODataCsrf } from '../odata-sap-s4-products/useSapODataCsrf.js'

export const gatewayConfig = defineConfig({
  plugins: () => [useSapODataCsrf()]
})
```
