# @graphql-mesh/plugin-sap-odata-csrf

## 0.1.0

### Minor Changes

#### Add `@graphql-mesh/plugin-sap-odata-csrf` for SAP Gateway CSRF on Hive Gateway. The plugin fetches `X-CSRF-Token`, retries once after `403` with `Required`, and buffers mutating request bodies so the retry can resend. `endpoint` is the token Fetch URL and the traffic scope. Hive Gateway `onFetch` sees every upstream fetch; the wrapped fetch re-checks the final URL and method so a later rewrite cannot skip CSRF or apply an earlier root. A root path of `/` covers every path on that origin. A challenge reuses a different cached token only when the cache changed during that attempt. Token-bearing requests do not follow redirects. Remote credential traffic requires HTTPS; loopback HTTP remains allowed. Refresh merges Set-Cookie updates with the acquired session cookie and keeps that cookie if token refresh fails. Cookie-pair names are matched exactly when merging.

[#10254](https://github.com/ardatan/graphql-mesh/pull/10254) ·
[`e703bcb`](https://github.com/ardatan/graphql-mesh/commit/e703bcb248a0a90ec0fbeb53b67ff57d7efce58f)
· Thanks [@ardatan](https://github.com/ardatan)

Migration: if you copied the earlier example helper, install this package and register
`useSapODataCsrf` in `gateway.config.ts`. Scope one plugin instance to one SAP service root and one
credential context.
