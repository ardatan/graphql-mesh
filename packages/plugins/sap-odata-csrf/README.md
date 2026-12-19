<p align="center">
  <a href="https://graphql-mesh.dev">
    <img src="https://graphql-mesh.dev/logo.svg" height="80" alt="GraphQL Mesh" />
  </a>
</p>

# `@graphql-mesh/plugin-sap-odata-csrf`

[![npm version](https://img.shields.io/npm/v/@graphql-mesh/plugin-sap-odata-csrf.svg)](https://www.npmjs.com/package/@graphql-mesh/plugin-sap-odata-csrf)
[![license](https://img.shields.io/npm/l/@graphql-mesh/plugin-sap-odata-csrf.svg)](https://github.com/ardatan/graphql-mesh/blob/master/LICENSE)

Hive Gateway plugin that fetches a SAP Gateway CSRF token, attaches it to mutating OData calls
(including `POST /$batch`), and retries once after `403` with `X-CSRF-Token: Required`.

Hive Gateway `onFetch` sees every upstream fetch. Register this plugin only for the SAP service it
should protect. `endpoint` is the token Fetch URL and the traffic scope: mutating requests whose URL
is not under that root are left unchanged. Omitting `endpoint` derives the root from each request
URL.

Scope one plugin instance to one SAP service root and one credential context.

Remote token and mutation traffic must use an absolute HTTPS URL. HTTP is allowed only for loopback
hosts (`localhost`, `127.0.0.1`, `::1`). Token-bearing requests do not follow redirects. A token
refresh merges SAP `Set-Cookie` updates with the acquired session cookie and keeps that cookie if
the refresh fails. Cookie-pair names are matched exactly.

CSRF stays out of the OData loader and Connect transport.

## Installation

```bash
npm i @graphql-mesh/plugin-sap-odata-csrf
# or
pnpm add @graphql-mesh/plugin-sap-odata-csrf
```

## Usage

```ts
import { defineConfig } from '@graphql-hive/gateway'
import { useSapODataCsrf } from '@graphql-mesh/plugin-sap-odata-csrf'

export const gatewayConfig = defineConfig({
  plugins: () => [
    useSapODataCsrf({
      endpoint: 'https://host/sap/opu/odata4/sap/api_product/srvd_a2x/sap/api_product/0001'
    })
  ]
})
```

## Documentation

- [S/4HANA-like OData product service](https://graphql-mesh.dev/v2/examples/sap-s4-odata)
- [GitHub repository](https://github.com/ardatan/graphql-mesh)
- [Issue tracker](https://github.com/ardatan/graphql-mesh/issues)
