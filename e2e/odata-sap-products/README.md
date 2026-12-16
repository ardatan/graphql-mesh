# E2E: SAP S/4HANA-like OData V4 product service

Connectors-path coverage for parentheses entity keys, multipart `$batch`, and CSRF via
`@graphql-mesh/plugin-sap-odata-csrf` (Hive Gateway `onFetch`) against
[mock-sap](https://pypi.org/project/mock-sap/) `0.23.0` (`python:3.12-slim`; no published Hub
image).

Docs: [S/4HANA-like OData product service](https://graphql-mesh.dev/v2/examples/sap-s4-odata)
(website Examples section).

```sh
yarn test:e2e e2e/odata-sap-products
```
