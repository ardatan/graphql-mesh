# E2E: SAP S/4HANA-like OData V4 product service

Connectors-path coverage for parentheses entity keys, multipart `$batch`, and an **inline** Hive
Gateway CSRF `onFetch` helper against [mock-sap](https://pypi.org/project/mock-sap/) `0.23.0`
(`python:3.12-slim`; no published Hub image). The helper refreshes the CSRF token on `403` with
`X-CSRF-Token: Required` (session expiry) and retries the upstream call once.

Compose fetches **`$metadata` live** from the mock container (`{endpoint}/$metadata`) — there is no
checked-in metadata fixture.

Docs (Examples):
[S/4HANA-like OData product service](https://graphql-mesh.dev/v2/examples/sap-s4-odata).

```sh
yarn test:e2e e2e/odata-sap-products
```
