---
'@graphql-mesh/transport-http': patch
---

HTTP transport always enables cross-context in-flight request deduplication again so identical concurrent client operations share one upstream fetch, including MeshFetch-style fetch functions.
