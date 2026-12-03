---
'json-machete': minor
'@graphql-mesh/transport-connect': patch
'@omnigraph/odata': patch
'@omnigraph/json-schema': patch
---

`json-machete` now exports `joinUrlPreservingPathAmpersands`, a `url-join@6` wrapper that keeps literal `&` characters in URL paths (`url-join@6` would turn `/a&b` into `/a?b`).

`@graphql-mesh/transport-connect` (connector URLs and OData `$batch` URLs) and `@omnigraph/odata` (`$metadata` URL) use it, replace their direct `url-join` dependency with `json-machete`, and `transport-connect` keeps scheme-like relative paths such as `users:lookup` relative when no base URL is set. `@omnigraph/json-schema` drops its unused `url-join` dependency.
