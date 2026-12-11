---
'@graphql-tools/executor-http': patch
---

Skip allocating a lazy `response.headers` getter on every subgraph HTTP response when `exposeHTTPDetailsInExtensions` is off. Happy-path results never attach those extensions; error paths still keep status, statusText, and body.
