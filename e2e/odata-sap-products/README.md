# E2E: SAP S/4HANA-like OData V4 product service

Connectors-path coverage for parentheses entity keys, multipart `$batch`, and an **inline** Hive
Gateway CSRF `onFetch` helper against [mock-sap](https://pypi.org/project/mock-sap/) `0.23.0`
(`python:3.12-slim`; no published Hub image). The helper refreshes the CSRF token on `403` with
`X-CSRF-Token: Required` (session expiry) and retries the upstream call once. Scope one helper
instance to one SAP service root and one credential context.

The gateway also installs `useAssertMultipartBatchHttpTerminator`: mock-sap is lenient about a
missing blank line after bodiless GET `$batch` part headers, while SAP Gateway returns 400 once RFC
2046 treats the CRLF before `--boundary` as delimiter framing. The assert plugin rejects that
failure mode before the mock can hide it.

Compose fetches **`$metadata` live** from the mock container (`{endpoint}/$metadata`) — there is no
checked-in metadata fixture.

Docs (Examples):
[S/4HANA-like OData product service](https://graphql-mesh.dev/v2/examples/sap-s4-odata).

```sh
yarn test:e2e e2e/odata-sap-products
```
