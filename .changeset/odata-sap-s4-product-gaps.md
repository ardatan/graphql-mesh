---
'@omnigraph/odata': minor
'@graphql-mesh/transport-connect': minor
---

SAP S/4HANA / OData V4 product-service compatibility: parentheses entity key URLs and standards-compliant multipart `$batch`.

**Why:** Strict OData V4 backends (SAP S/4HANA product services) reject Mesh's historical key-as-segment URLs (`/EntitySet/key/`) and LF-only multipart `$batch` bodies that embed absolute request URLs.

**What changed:**

- `@omnigraph/odata` `entityKeyFormat: 'parentheses'` emits OData protocol paths such as `/Product('{$args.Product}')` (string/Guid keys quoted; numerics unquoted). Default remains `'path'`.
- `transport-connect` multipart `$batch` now uses CRLF MIME lines and path-relative request-targets without a leading `/` (plus `Host`), matching OData 4.0 / SAP Gateway expectations (a leading `/` is an absolute-path ref vs the host root).

SAP Gateway `X-CSRF-Token` for POST / `$batch` is a **copy-paste Hive Gateway `onFetch` example** in the docs (`/v2/examples/sap-s4-odata`) and an inline helper in `e2e/odata-sap-products`. There is **no** CSRF plugin package; transport stays free of SAP-specific CSRF.

**Migration:** TripPin / MS Graph configs keep working with defaults. For SAP S/4HANA-style product services:

```ts
loadODataSubgraph('ProductService', {
  endpoint: 'https://…/sap/opu/odata4/sap/api_product/srvd_a2x/sap/api_product/0001/',
  entityKeyFormat: 'parentheses',
  batch: 'multipart',
})
```
