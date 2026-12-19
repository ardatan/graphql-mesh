---
'@graphql-mesh/plugin-sap-odata-csrf': minor
---

Add `@graphql-mesh/plugin-sap-odata-csrf` for SAP Gateway CSRF on Hive Gateway. The plugin fetches `X-CSRF-Token`, retries once after `403` with `Required`, and buffers mutating request bodies so the retry can resend.

Migration: if you copied the earlier example helper, install this package and register `useSapODataCsrf` in `gateway.config.ts`. Scope one plugin instance to one SAP service root and one credential context.
